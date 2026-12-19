"""Portable regression test also runnable against the pre-fix implementation."""

import pytest

from worker.anomaly_store import persist_anomaly, ANOMALIES_STREAM, anomaly_trace_key


@pytest.mark.asyncio
async def test_persisted_event_replay_cannot_append_duplicate(redis_client):
    finding = {"trace_id": "replay", "span_id": "same-span", "rule": "crashes"}
    await persist_anomaly(redis_client, finding)
    await persist_anomaly(redis_client, finding)
    assert await redis_client.xlen(ANOMALIES_STREAM) == 1
    assert await redis_client.llen(anomaly_trace_key("replay")) == 1
