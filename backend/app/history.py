import json
import time
from datetime import datetime, timezone
from fastapi import APIRouter, HTTPException, Query
from typing import Optional
from spanquarry.schema import Trace, Span
from app.redis_client import get_redis

router = APIRouter()

EVENTS_STREAM = "agentscope:events"
ANOMALIES_STREAM = "agentscope:anomalies"
TRACES_ZSET = "agentscope:traces"
TRACE_LIST_PREFIX = "agentscope:trace:"
TRACE_PAYLOAD_LIST_PREFIX = "agentscope:trace-payload:"
TRACE_METADATA_PREFIX = "agentscope:trace-meta:"
ANOMALY_TRACE_PREFIX = "agentscope:anomaly-trace:"
ANOMALY_INDEX_READY = "agentscope:index:anomalies:v1"
PROCESS_STARTED_AT = time.monotonic()
CACHE_TRACE_METADATA_SCRIPT = """
if redis.call('LLEN', KEYS[1]) ~= tonumber(ARGV[1]) then
    return 0
end
redis.call('HSET', KEYS[2],
    'start_time', ARGV[2],
    'end_time', ARGV[3],
    'is_complete', ARGV[4],
    'status', ARGV[5])
return 1
"""


async def _anomalies_for_trace(trace_id: str) -> list[dict]:
    """Return anomaly flags in detection order using the per-trace index."""
    flags: list[dict] = []
    indexed = await get_redis().lrange(f"{ANOMALY_TRACE_PREFIX}{trace_id}", 0, -1)
    if indexed:
        for payload in indexed:
            try:
                flags.append(json.loads(payload))
            except Exception:
                pass
        return flags

    # Once the worker has completed its startup migration, an absent list
    # means this trace has no flags. This avoids an O(total anomalies) scan on
    # every clean history request.
    if await get_redis().get(ANOMALY_INDEX_READY):
        return flags

    # Compatibility path while the worker migrates records written by an
    # older release. It disappears from the hot path once the ready marker is
    # present.
    events = await get_redis().xrange(ANOMALIES_STREAM, min="-", max="+")
    for _message_id, message in events:
        payload = message.get(b"payload") or message.get("payload")
        if not payload:
            continue
        try:
            data = json.loads(payload)
            if data.get("trace_id") == trace_id:
                flags.append(data)
        except Exception:
            pass
    return flags


async def _scan_stream():
    """Full-stream scan (legacy path). Returns the raw (message_id, payload_json) list
    in strict arrival order. Used only as a fallback/rebuild path for events written
    before the per-trace index existed (Week 9 load-test optimization)."""
    events = await get_redis().xrange(EVENTS_STREAM, min="-", max="+")
    result = []
    for message_id, message in events:
        payload = message.get(b"payload") or message.get("payload")
        if payload:
            result.append((str(message_id), payload))
    return result


async def _indexed_message_ids(trace_id: str) -> list[str]:
    """Message IDs sorted by authoritative Redis stream order.

    Sorting also repairs reads of indexes created by the older non-atomic
    XADD/RPUSH path, whose list insertion order could race across workers.
    """
    ids = await get_redis().lrange(f"{TRACE_LIST_PREFIX}{trace_id}", 0, -1)
    return sorted((str(i) for i in ids), key=_stream_id_key)


async def _indexed_payloads(trace_id: str) -> list[str]:
    """Return the O(trace-size), single-round-trip payload index when complete.

    Comparing the legacy ID-list length with the payload-list length keeps
    upgrades safe: a trace written before this index existed remains on the
    message-ID fallback instead of returning only its newly appended suffix.
    MULTI gives both reads one Redis snapshot while concurrent ingest scripts
    continue to append the two lists atomically.
    """
    pipe = get_redis().pipeline(transaction=True)
    pipe.llen(f"{TRACE_LIST_PREFIX}{trace_id}")
    pipe.lrange(f"{TRACE_PAYLOAD_LIST_PREFIX}{trace_id}", 0, -1)
    indexed_count, payloads = await pipe.execute()
    if indexed_count and indexed_count == len(payloads):
        return list(payloads)
    return []


def _stream_id_key(message_id: str) -> tuple[int, int]:
    milliseconds, sequence = message_id.split("-", 1)
    return int(milliseconds), int(sequence)


async def _rebuild_index_for_trace(trace_id: str, scanned: list[tuple[str, str]]) -> None:
    """Populate the per-trace index entries discovered during a fallback scan."""
    try:
        pipe = get_redis().pipeline(transaction=False)
        first = True
        for message_id, payload in scanned:
            try:
                span_data = json.loads(payload)
            except Exception:
                continue
            if span_data.get("trace_id") != trace_id:
                continue
            ts_ms = int(message_id.split("-")[0])
            pipe.zadd(TRACES_ZSET, {trace_id: ts_ms})
            pipe.rpush(f"{TRACE_LIST_PREFIX}{trace_id}", message_id)
            first = False
        if not first:
            await pipe.execute()
    except Exception:
        pass


async def _trace_ids() -> list[str]:
    """Return distinct trace IDs, most recently active first."""
    trace_ids = await get_redis().zrevrange(TRACES_ZSET, 0, -1)
    if trace_ids:
        return list(trace_ids)

    # Index empty — fall back to a full scan (pre-index data) and rebuild.
    scanned = await _scan_stream()
    if not scanned:
        return []
    last_seen: dict[str, str] = {}
    for message_id, payload in scanned:
        try:
            trace_id = json.loads(payload).get("trace_id")
        except Exception:
            continue
        if trace_id:
            last_seen[trace_id] = message_id
    try:
        pipe = get_redis().pipeline(transaction=False)
        for trace_id, message_id in last_seen.items():
            pipe.zadd(TRACES_ZSET, {trace_id: int(message_id.split("-")[0])})
        await pipe.execute()
    except Exception:
        pass
    return sorted(last_seen.keys(), key=lambda t: _stream_id_key(last_seen[t]), reverse=True)


async def _span_payloads_for_trace(trace_id: str) -> list[str]:
    """Load one trace's payloads in authoritative Redis arrival order."""
    span_payloads = await _indexed_payloads(trace_id)

    if not span_payloads:
        # Compatibility path for traces created before the payload index.
        message_ids = await _indexed_message_ids(trace_id)
        if message_ids:
            pipe = get_redis().pipeline(transaction=False)
            for mid in message_ids:
                pipe.xrange(EVENTS_STREAM, min=mid, max=mid)
            for rows in await pipe.execute():
                for _mid, message in rows:
                    payload = message.get(b"payload") or message.get("payload")
                    if payload:
                        span_payloads.append(payload)

    if not span_payloads:
        # No index entries, or the index outlived the stream: preserve the
        # legacy scan/rebuild behavior and strict arrival order.
        scanned = await _scan_stream()
        for _message_id, payload in scanned:
            try:
                if json.loads(payload).get("trace_id") == trace_id:
                    span_payloads.append(payload)
            except Exception:
                pass
        if span_payloads:
            await _rebuild_index_for_trace(trace_id, scanned)

    return span_payloads


def _parse_spans(span_payloads: list[str]) -> list[Span]:
    spans: list[Span] = []
    for payload in span_payloads:
        try:
            spans.append(Span(**json.loads(payload)))
        except Exception:
            pass
    return spans


def _trace_metadata(trace_id: str, spans: list[Span]) -> dict:
    """Summarize lifecycle events without changing the canonical schema."""
    if not spans:
        return {
            "trace_id": trace_id,
            "start_time": None,
            "end_time": None,
            "is_complete": False,
            "status": "active",
        }

    latest_by_span_id: dict[str, Span] = {}
    for span in spans:
        latest_by_span_id[span.span_id] = span
    latest_spans = list(latest_by_span_id.values())
    is_complete = bool(latest_spans) and all(span.end_time is not None for span in latest_spans)
    has_error = any(span.status.status == "error" for span in latest_spans)
    completed_times = [span.end_time for span in latest_spans if span.end_time]

    return {
        "trace_id": trace_id,
        "start_time": min(span.start_time for span in spans).isoformat(),
        "end_time": max(completed_times).isoformat() if is_complete and completed_times else None,
        "is_complete": is_complete,
        "status": "error" if has_error else ("success" if is_complete else "active"),
    }


async def _cached_trace_metadata(trace_id: str) -> dict:
    """Read a compact summary, rebuilding it once when absent or invalidated."""
    key = f"{TRACE_METADATA_PREFIX}{trace_id}"
    cached = await get_redis().hgetall(key)
    required = {"start_time", "end_time", "is_complete", "status"}
    if required.issubset(cached):
        return {
            "trace_id": trace_id,
            "start_time": cached["start_time"] or None,
            "end_time": cached["end_time"] or None,
            "is_complete": cached["is_complete"] == "1",
            "status": cached["status"],
        }

    span_payloads = await _span_payloads_for_trace(trace_id)
    spans = _parse_spans(span_payloads)
    metadata = _trace_metadata(trace_id, spans)
    # Cache only if no event arrived after the snapshot was read. If an ingest
    # wins the race, its list append changes LLEN and this script does nothing;
    # if it arrives later, ingest atomically deletes the cache again.
    await get_redis().eval(
        CACHE_TRACE_METADATA_SCRIPT,
        2,
        f"{TRACE_LIST_PREFIX}{trace_id}",
        key,
        len(span_payloads),
        metadata["start_time"] or "",
        metadata["end_time"] or "",
        "1" if metadata["is_complete"] else "0",
        metadata["status"],
    )
    return metadata


@router.get("/traces")
async def list_traces():
    """List traces with lightweight lifecycle metadata for replay selection."""
    trace_ids = await _trace_ids()
    traces = []
    for trace_id in trace_ids:
        traces.append(await _cached_trace_metadata(trace_id))
    # Keep trace_ids during the additive response migration for existing clients.
    return {"trace_ids": trace_ids, "traces": traces}


@router.get("/stats")
async def get_cumulative_stats():
    """Return persistent trace/anomaly totals plus this backend process uptime."""
    trace_ids = await _trace_ids()
    anomalous_trace_ids: set[str] = set()

    # The worker's per-trace lists survive independently of stream trimming.
    async for key in get_redis().scan_iter(match=f"{ANOMALY_TRACE_PREFIX}*"):
        if await get_redis().llen(key):
            anomalous_trace_ids.add(str(key)[len(ANOMALY_TRACE_PREFIX):])

    # Include legacy records until/while the worker builds those indexes.
    anomaly_rows = await get_redis().xrange(ANOMALIES_STREAM, min="-", max="+")
    for _message_id, message in anomaly_rows:
        payload = message.get(b"payload") or message.get("payload")
        if not payload:
            continue
        try:
            trace_id = json.loads(payload).get("trace_id")
            if trace_id:
                anomalous_trace_ids.add(trace_id)
        except Exception:
            pass

    return {
        "total_traces": len(trace_ids),
        "anomalous_traces": len(anomalous_trace_ids),
        "uptime_seconds": max(0.001, round(time.monotonic() - PROCESS_STARTED_AT, 3)),
        "generated_at": datetime.now(timezone.utc).isoformat(),
    }


@router.get("/history/{trace_id}", response_model=Trace)
async def get_trace_history(
    trace_id: str,
    start_ts: Optional[str] = Query(None, description="Start timestamp for XRANGE bound"),
    end_ts: Optional[str] = Query(None, description="End timestamp for XRANGE bound")
):
    span_payloads = await _span_payloads_for_trace(trace_id)
    spans = _parse_spans(span_payloads)

    if not spans:
        raise HTTPException(status_code=404, detail="Trace not found or no spans recorded")

    start_time = min(span.start_time for span in spans)
    end_time_candidates = [span.end_time for span in spans if span.end_time]
    end_time = max(end_time_candidates) if end_time_candidates else None
    status = "error" if any(span.status.status == "error" for span in spans) else "success"

    # FR-8 / Flow 5: replay must carry the same anomaly flags the live WS
    # path delivered — flags live in their own stream (written by the worker),
    # so they must be merged here explicitly.
    anomalies = await _anomalies_for_trace(trace_id)

    return Trace(
        trace_id=trace_id,
        spans=spans,
        start_time=start_time,
        end_time=end_time,
        status=status,
        anomalies=anomalies if anomalies else None,
    )
