import argparse
import asyncio
import json
import os
import subprocess
import sys
import time
from datetime import datetime, timezone
from uuid import uuid4
import httpx
import redis
from websockets import connect


async def wait_for_crash(websocket, trace_id: str) -> None:
    span_received = False
    crash_received = False
    async for message in websocket:
        event = json.loads(message)
        if event.get("trace_id") != trace_id:
            continue
        if event.get("is_anomaly"):
            crash_received |= event.get("rule") == "crashes"
        else:
            span_received |= event.get("span_id") == trace_id
        if span_received and crash_received:
            return
    raise RuntimeError("WebSocket closed before the smoke span and crash arrived")


async def verify_stack(base_url: str, api_key: str) -> None:
    trace_id = f"smoke-{uuid4().hex}"
    test_span = {
        "trace_id": trace_id,
        "span_id": trace_id,
        "span_type": "llm_call",
        "name": "SmokeTestNode",
        "start_time": datetime.now(timezone.utc).isoformat(),
        "agent_id": "smoke-test-agent",
        "status": {"status": "error", "exception_details": "intentional test crash"},
    }
    ws_url = "ws" + base_url.removeprefix("http") + "/ws?last_event_id=0-0&last_anomaly_id=0-0"
    async with httpx.AsyncClient(base_url=base_url, timeout=5) as client:
        rejected = await client.post("/ingest", json=test_span)
        assert rejected.status_code == 401, f"Expected HTTP 401, got {rejected.status_code}"

        async with connect(ws_url) as websocket:
            accepted = await client.post("/ingest", headers={"Authorization": f"Bearer {api_key}"}, json=test_span)
            accepted.raise_for_status()
            assert accepted.json()["span_id"] == trace_id
            await asyncio.wait_for(wait_for_crash(websocket, trace_id), timeout=10)

        traces = await client.get("/traces")
        traces.raise_for_status()
        assert trace_id in traces.json()["trace_ids"]
        history = await client.get(f"/history/{trace_id}")
        history.raise_for_status()
        replay = history.json()
        assert any(span["span_id"] == trace_id for span in replay["spans"])
        assert any(anomaly["rule"] == "crashes" for anomaly in replay["anomalies"] or [])

    print("PASS: ingest auth, live span and crash, trace listing, and historical replay")

def stop_process(process: subprocess.Popen, grace_seconds: float = 5.0) -> None:
    """Stop a child without turning a successful smoke assertion into failure."""
    if process.poll() is not None:
        return
    process.terminate()
    try:
        process.wait(timeout=grace_seconds)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait(timeout=grace_seconds)

async def run_smoke_test():
    print("Starting SpanQuarry E2E Smoke Test...")

    env = os.environ.copy()
    env.setdefault("SPANQUARRY_API_KEY", "smoke-test-key")
    env.setdefault("REDIS_URL", "redis://127.0.0.1:6379/14")

    # Redis is an explicit prerequisite. CI supplies it as a service; local
    # users can start just Redis with `docker compose -f infra/docker-compose.yml
    # up -d redis`. DB 14 keeps this destructive smoke-test cleanup isolated
    # from the normal stack on DB 0 and backend unit tests on DB 15.
    store = redis.Redis.from_url(env["REDIS_URL"], decode_responses=True)
    try:
        store.ping()
    except redis.RedisError as exc:
        raise RuntimeError(
            "Redis is required for the smoke test; start the Redis service first"
        ) from exc
    store.flushdb()

    print("Starting Uvicorn backend and worker...")
    # Start the backend server as a subprocess
    backend_proc = subprocess.Popen(
        [sys.executable, "-m", "uvicorn", "app.ingest:app", "--host", "127.0.0.1", "--port", "8000"],
        cwd="backend",
        env=env
    )
    
    # Start the anomaly worker
    worker_proc = subprocess.Popen(
        [sys.executable, "main.py"],
        cwd="worker",
        env=env
    )

    try:
        # Wait for backend to start
        for _ in range(30):
            try:
                res = httpx.get("http://127.0.0.1:8000/docs")
                if res.status_code == 200:
                    print("Backend started successfully.")
                    break
            except httpx.RequestError:
                time.sleep(0.5)
        else:
            raise RuntimeError("Backend failed to start within 15 seconds.")

        await verify_stack("http://127.0.0.1:8000", env["SPANQUARRY_API_KEY"])
    finally:
        print("Cleaning up...")
        # Uvicorn can wait on an outstanding blocking Redis XREAD after SIGTERM
        # on Linux. Escalate to kill after a bounded grace period, and always
        # stop both children even if one needs escalation.
        stop_process(backend_proc)
        stop_process(worker_proc)
        try:
            store.flushdb()
        finally:
            store.close()
        print("Done.")

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Verify SpanQuarry ingestion, live events, and replay")
    parser.add_argument("--base-url", help="Use a running test stack instead of launching isolated processes")
    args = parser.parse_args()
    if args.base_url:
        asyncio.run(verify_stack(args.base_url.rstrip("/"), os.environ["SPANQUARRY_API_KEY"]))
    else:
        asyncio.run(run_smoke_test())
