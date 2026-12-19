import json
import asyncio
import hashlib

import pytest
from redis.exceptions import ResponseError

from worker.anomaly_store import (
    ANOMALIES_STREAM,
    ANOMALY_INDEX_READY,
    ANOMALY_DEDUP_READY,
    anomaly_dedup_key,
    anomaly_identity,
    anomaly_trace_key,
    ensure_anomaly_index,
    persist_anomaly,
)


@pytest.mark.asyncio
async def test_persist_anomaly_updates_stream_and_trace_index(redis_client):
    anomaly = {"trace_id": "trace-a", "span_id": "span-a", "rule": "crashes"}
    await persist_anomaly(redis_client, anomaly)

    stream = await redis_client.xrange(ANOMALIES_STREAM)
    indexed = await redis_client.lrange(anomaly_trace_key("trace-a"), 0, -1)
    assert json.loads(stream[0][1]["payload"]) == anomaly
    assert [json.loads(payload) for payload in indexed] == [anomaly]


@pytest.mark.asyncio
async def test_startup_migrates_legacy_anomalies(redis_client):
    anomaly = {"trace_id": "legacy-trace", "span_id": "legacy-span", "rule": "timeouts"}
    await redis_client.xadd(ANOMALIES_STREAM, {"payload": json.dumps(anomaly)})

    await ensure_anomaly_index(redis_client)

    assert await redis_client.get(ANOMALY_INDEX_READY) == "1"
    indexed = await redis_client.lrange(anomaly_trace_key("legacy-trace"), 0, -1)
    assert [json.loads(payload) for payload in indexed] == [anomaly]
    assert await redis_client.get(ANOMALY_DEDUP_READY) == "1"
    assert await persist_anomaly(redis_client, anomaly) is False


@pytest.mark.asyncio
async def test_concurrent_replay_writes_once(redis_client):
    anomaly = {"trace_id": "t", "span_id": "s", "rule": "crashes", "rule_version": "2"}
    results = await asyncio.gather(*(persist_anomaly(redis_client, anomaly) for _ in range(20)))
    assert results.count(True) == 1
    assert await redis_client.xlen(ANOMALIES_STREAM) == 1
    assert await redis_client.llen(anomaly_trace_key("t")) == 1
    assert await redis_client.scard(anomaly_dedup_key("t")) == 1
    assert anomaly_identity(anomaly) == hashlib.sha256(b"crashes:s:t").hexdigest()
    assert await persist_anomaly(redis_client, {**anomaly, "rule_version": "3"}) is False
    assert await persist_anomaly(redis_client, {**anomaly, "rule": "timeouts"}) is True


@pytest.mark.asyncio
async def test_existing_v1_index_still_seeds_dedup_on_upgrade(redis_client):
    anomaly = {"trace_id": "t", "span_id": "s", "rule": "crashes"}
    payload = json.dumps(anomaly)
    await redis_client.xadd(ANOMALIES_STREAM, {"payload": payload})
    await redis_client.rpush(anomaly_trace_key("t"), payload)
    await redis_client.set(ANOMALY_INDEX_READY, "1")
    await ensure_anomaly_index(redis_client)
    await ensure_anomaly_index(redis_client)
    assert await redis_client.llen(anomaly_trace_key("t")) == 1
    assert await persist_anomaly(redis_client, anomaly) is False


@pytest.mark.asyncio
async def test_wrong_key_type_does_not_reserve_identity(redis_client):
    anomaly = {"trace_id": "t", "span_id": "s", "rule": "crashes"}
    await redis_client.set(anomaly_trace_key("t"), "invalid-list")
    with pytest.raises(ResponseError, match="WRONGTYPE"):
        await persist_anomaly(redis_client, anomaly)
    assert not await redis_client.exists(anomaly_dedup_key("t"))
    assert await redis_client.xlen(ANOMALIES_STREAM) == 0
