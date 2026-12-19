"""Durable anomaly persistence with a per-trace read index."""

from __future__ import annotations

import json
import hashlib
from collections import defaultdict
from typing import Any


ANOMALIES_STREAM = "agentscope:anomalies"
ANOMALY_TRACE_PREFIX = "agentscope:anomaly-trace:"
ANOMALY_INDEX_READY = "agentscope:index:anomalies:v1"
ANOMALY_DEDUP_READY = "agentscope:index:anomaly-dedup:v1"
ANOMALY_DEDUP_PREFIX = "agentscope:anomaly-keys:"

# Atomic visibility, not Redis rollback: preflight key types before mutating.
# Unexpected server/runtime failures after a write still require reconciliation.
PERSIST_ANOMALY_SCRIPT = """
local expected = {'set', 'stream', 'list'}
for i = 1, 3 do
    local actual = redis.call('TYPE', KEYS[i]).ok
    if actual ~= 'none' and actual ~= expected[i] then
        return redis.error_reply('WRONGTYPE anomaly persistence key ' .. tostring(i))
    end
end
if redis.call('SADD', KEYS[1], ARGV[1]) == 0 then
    return 0
end
redis.call('XADD', KEYS[2], '*', 'payload', ARGV[2])
redis.call('RPUSH', KEYS[3], ARGV[2])
return 1
"""


def anomaly_trace_key(trace_id: str) -> str:
    return f"{ANOMALY_TRACE_PREFIX}{trace_id}"


def anomaly_dedup_key(trace_id: str) -> str:
    return f"{ANOMALY_DEDUP_PREFIX}{trace_id}"


def anomaly_identity(anomaly: dict[str, Any]) -> str:
    """One finding per rule/span/trace, intentionally independent of rule version."""
    raw = f"{anomaly['rule']}:{anomaly['span_id']}:{anomaly['trace_id']}"
    return hashlib.sha256(raw.encode('utf-8')).hexdigest()


async def ensure_anomaly_index(redis_client) -> None:
    """Build the index once for anomaly records created before this version.

    Ingestion is independent of the worker, so this startup migration cannot
    stall or reject monitored-agent traffic (RULES.md invariant #6).
    """
    index_ready = await redis_client.get(ANOMALY_INDEX_READY)
    if index_ready and await redis_client.get(ANOMALY_DEDUP_READY):
        return

    by_trace: dict[str, list[str]] = defaultdict(list)
    existing_keys: dict[str, set[str]] = defaultdict(set)
    for _message_id, message in await redis_client.xrange(ANOMALIES_STREAM, min="-", max="+"):
        payload = message.get("payload") or message.get(b"payload")
        if not payload:
            continue
        try:
            anomaly = json.loads(payload)
            if not isinstance(anomaly, dict):
                continue
            trace_id = anomaly.get("trace_id")
        except (TypeError, json.JSONDecodeError):
            continue
        if trace_id:
            by_trace[trace_id].append(payload)
            if anomaly.get("rule") and anomaly.get("span_id"):
                existing_keys[trace_id].add(anomaly_identity(anomaly))

    pipe = redis_client.pipeline(transaction=True)
    for trace_id, payloads in by_trace.items():
        if not index_ready:
            key = anomaly_trace_key(trace_id)
            pipe.delete(key)
            pipe.rpush(key, *payloads)
        if existing_keys[trace_id]:
            pipe.sadd(anomaly_dedup_key(trace_id), *existing_keys[trace_id])
    pipe.set(ANOMALY_INDEX_READY, "1")
    pipe.set(ANOMALY_DEDUP_READY, "1")
    await pipe.execute()


async def persist_anomaly(redis_client, anomaly: dict[str, Any]) -> bool:
    """Reserve identity and append stream/list in one Lua execution; False = duplicate.

    A worker-process crash cannot separate SADD from the record writes. This is
    scoped crash-replay deduplication, not universal exactly-once processing or
    rollback on Redis script/runtime failures. No TTL until retention is defined.
    """
    payload = json.dumps(anomaly)
    result = await redis_client.eval(
        PERSIST_ANOMALY_SCRIPT, 3,
        anomaly_dedup_key(anomaly["trace_id"]), ANOMALIES_STREAM,
        anomaly_trace_key(anomaly["trace_id"]), anomaly_identity(anomaly), payload,
    )
    return result == 1
