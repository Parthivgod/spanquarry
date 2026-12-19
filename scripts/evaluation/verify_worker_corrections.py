"""Observed HTTP -> Redis -> real worker verification on an EMPTY isolated DB.

No live DB cleanup, agent/LLM calls, or production fault hook. Checkpoint pausing
is installed only in a test-process launcher; the production worker is unmodified.
"""

from __future__ import annotations

import argparse
import asyncio
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import subprocess
import socket
import sys
import tempfile
import time

import httpx
import redis

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from spanquarry.adapters.langgraph import LangGraphAdapter
from spanquarry.schema import Span
from langchain_core.tracers.schemas import Run
from worker.harness import inject
from anomaly_validation import build_corpus


PAUSE_CHECKPOINT = '''
import asyncio
import main
original_set = main.redis_client.set
async def pause_checkpoint(name, value, *args, **kwargs):
    if name == "agentscope:worker:last_id":
        await original_set("agentscope:verification:checkpoint-paused", value)
        await asyncio.Event().wait()
    return await original_set(name, value, *args, **kwargs)
main.redis_client.set = pause_checkpoint
asyncio.run(main.main())
'''

EVALUATION_ERROR = '''
import asyncio
import main
def reject_span(self, span):
    raise RuntimeError("controlled evaluation failure for verification")
main.AnomalyEngine.evaluate = reject_span
asyncio.run(main.main())
'''


def stop(process):
    if process and process.poll() is None:
        process.terminate()
        try:
            process.wait(timeout=3)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait(timeout=3)


def wait_for(predicate, description, timeout=15):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        value = predicate()
        if value:
            return value
        time.sleep(0.05)
    raise AssertionError(f"Timed out waiting for {description}")


def span(sid, trace, *, tokens=0, duration=0.1, active=False, **extra):
    now = datetime.now(timezone.utc)
    values = dict(span_id=sid, trace_id=trace, span_type="tool_call", name=sid,
                  agent_id="verification-agent", input={"sid": sid}, output={"ok": True},
                  start_time=now, end_time=None if active else now + timedelta(seconds=duration),
                  token_usage={"total_tokens": tokens})
    values.update(extra)
    return Span(**values)


def verify(url, port, output, corpus_result=None):
    store = redis.Redis.from_url(url, decode_responses=True)
    db = store.connection_pool.connection_kwargs.get("db", 0)
    if db not in (11, 12, 13):
        raise ValueError("Verification only permits explicitly isolated Redis DB 11, 12, or 13")
    store.ping()
    if store.dbsize():
        raise ValueError(f"DB {db} is nonempty; refusing to change existing data")
    with socket.socket() as port_check:
        port_check.bind(("127.0.0.1", port))  # Refuse an occupied port before touching the test DB.
    env = os.environ.copy()
    env["PYTHONIOENCODING"] = "utf-8"
    for key in list(env):
        if key.startswith("SPANQUARRY_ANOMALY_"):
            env.pop(key)
    env.update(REDIS_URL=url, SPANQUARRY_API_KEY="worker-verification-key",
               SPANQUARRY_INGEST_URL=f"http://127.0.0.1:{port}/ingest")
    base = f"http://127.0.0.1:{port}"
    report = {"verified_at": datetime.now(timezone.utc).isoformat(),
              "redis_db": db, "backend_port": port, "checks": {},
              "implementation_commit": subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()}
    if corpus_result:
        current = json.loads(corpus_result.read_text(encoding="utf-8"))
        baseline = json.loads((ROOT / "manuscript/evaluation-artifacts/2026-08-31-post-fix/anomaly_validation_postfix.json").read_text(encoding="utf-8"))
        assert current["design"]["total_scenarios"] == 1200
        comparison = {}
        for rule in baseline["heldout"]:
            actual = current["heldout"][rule]["production_metrics"]
            expected = baseline["heldout"][rule]["production_metrics"]
            comparison[rule] = {key: actual[key] for key in ("tp", "tn", "fp", "fn")}
            assert all(actual[key] == expected[key] for key in comparison[rule]), rule
            assert actual["precision"] == actual["recall"] == actual["f1"] == 1.0
        report["checks"]["full_corpus_matches_frozen_baseline"] = comparison
    worker = backend = None
    sent_count = 0
    logs = {}
    with tempfile.TemporaryDirectory(prefix="spanquarry-worker-verify-") as scratch:
        handles = []

        def launch(name, command, cwd, child_env):
            path = Path(scratch) / f"{name}.log"
            handle = path.open("w", encoding="utf-8")
            handles.append(handle)
            logs[name] = path
            return subprocess.Popen(command, cwd=cwd, env=child_env,
                                    stdout=handle, stderr=subprocess.STDOUT)

        def start_worker(name, override=None, paused=False, script=None):
            child_env = {**env, **(override or {})}
            launcher = PAUSE_CHECKPOINT if paused else script
            command = [sys.executable, "-c", launcher] if launcher else [sys.executable, "main.py"]
            process = launch(name, command, ROOT / "worker", child_env)
            try:
                wait_for(lambda: "Resuming from event ID" in logs[name].read_text(encoding="utf-8"),
                         f"{name} startup")
            except Exception:
                stop(process)
                raise
            return process

        def records(trace):
            return [json.loads(p) for p in store.lrange(f"agentscope:anomaly-trace:{trace}", 0, -1)]

        def caught_up():
            newest = store.xrevrange("agentscope:events", count=1)
            if newest:
                wait_for(lambda: store.get("agentscope:worker:last_id") == newest[0][0], "worker checkpoint")

        try:
            backend = launch("backend", [sys.executable, "-m", "uvicorn", "app.ingest:app",
                                          "--host", "127.0.0.1", "--port", str(port)], ROOT / "backend", env)
            with httpx.Client(base_url=base, headers={"Authorization": "Bearer worker-verification-key"}) as client:
                def backend_ready():
                    try:
                        return client.get("/traces").status_code == 200
                    except httpx.RequestError:
                        return False
                wait_for(backend_ready, "isolated backend startup")
                assert backend.poll() is None
                worker = start_worker("default")

                def send(event):
                    nonlocal sent_count
                    response = client.post("/ingest", json=event.model_dump(mode="json"))
                    response.raise_for_status()
                    assert response.json()["span_id"] == event.span_id
                    sent_count += 1

                inject.API_KEY = env["SPANQUARRY_API_KEY"]
                inject.INGEST_URL = env["SPANQUARRY_INGEST_URL"]
                asyncio.run(inject.inject_delegation_cycle())
                caught_up()
                cycle = next(r for r in records("synthetic-trace-1") if r["rule"] == "delegation_cycles")
                assert cycle["details"]["path"] == ["agent-A", "agent-B", "agent-A"]
                assert cycle["contributing_span_ids"] == ["delegation-1", "delegation-2", "delegation-3"]
                report["checks"]["cycle_harness_stored_record"] = cycle

                import uuid
                run = Run(id=uuid.uuid4(), name="http-503-tool", run_type="tool", inputs={},
                          outputs={"output": {"status_code": 503, "body": "structured failure"}},
                          start_time=datetime.now(timezone.utc), end_time=datetime.now(timezone.utc))
                tool = LangGraphAdapter(agent_id="http-agent", trace_id="structured-tool")._convert_run_to_span(run)
                assert tool.status.status == "success" and tool.tool_status == "error"
                before = datetime.now(timezone.utc)
                send(tool)
                caught_up()
                stored = next(r for r in records(tool.trace_id) if r["rule"] == "crashes")
                global_stored = next(json.loads(m["payload"]) for _, m in store.xrange("agentscope:anomalies")
                                     if json.loads(m["payload"])["span_id"] == tool.span_id)
                assert global_stored == stored
                detected = datetime.fromisoformat(stored["detected_at"])
                assert before <= detected <= datetime.now(timezone.utc)
                assert stored["rule_version"] == "2" and stored["threshold_snapshot"] == {}
                assert stored["contributing_span_ids"] == [tool.span_id] and stored["is_anomaly"]
                report["checks"]["structured_tool_and_persisted_metadata"] = stored

                # Retain the current caught-and-advance policy for invalid records.
                invalid_id = store.xadd("agentscope:events", {"payload": "not-json"})
                caught_up()
                assert store.get("agentscope:worker:last_id") == invalid_id
                report["checks"]["validation_failure_still_advances_checkpoint"] = True
                stop(worker)
                worker = start_worker("evaluation-error", script=EVALUATION_ERROR)
                send(span("evaluation-error-span", "evaluation-error", status={"status": "error"}))
                caught_up()
                assert not records("evaluation-error")
                assert "controlled evaluation failure" in logs["evaluation-error"].read_text(encoding="utf-8")
                report["checks"]["evaluation_failure_still_advances_checkpoint"] = True
                stop(worker)
                worker = start_worker("default-resumed")

                corpus = build_corpus(per_class=2)
                for case in corpus:
                    for event in case.spans:
                        send(event)
                caught_up()
                case_results = []
                for case in corpus:
                    predicted = any(r["rule"] == case.target_rule for r in records(case.spans[0].trace_id))
                    assert predicted == case.label, case.scenario_id
                    case_results.append({"case": case.scenario_id, "expected": case.label, "observed": predicted})
                report["checks"]["default_live_corpus_subset"] = case_results

                for index in range(3):
                    active = span(f"token-{index}", "token-lifecycle", tokens=6000, active=True)
                    send(active)
                    send(active.model_copy(update={"end_time": active.start_time + timedelta(seconds=0.1)}))
                caught_up()
                assert not any(r["rule"] == "token_spikes" for r in records("token-lifecycle"))
                send(span("token-3", "token-lifecycle", tokens=2001))
                caught_up()
                token = next(r for r in records("token-lifecycle") if r["rule"] == "token_spikes")
                assert token["details"]["cumulative_tokens"] == 20001
                assert len(token["contributing_span_ids"]) == 4
                report["checks"]["token_lifecycle_counted_once"] = token

                common_start = datetime.now(timezone.utc)
                for index in range(20):
                    active = span(f"storm-{index}", "storm-lifecycle", active=True, start_time=common_start)
                    send(active)
                    send(active.model_copy(update={"end_time": common_start + timedelta(seconds=0.1)}))
                caught_up()
                assert not any(r["rule"] == "message_storms" for r in records("storm-lifecycle"))
                send(span("storm-20", "storm-lifecycle", start_time=common_start))
                caught_up()
                storm = next(r for r in records("storm-lifecycle") if r["rule"] == "message_storms")
                assert storm["details"]["event_count"] == 21 and len(storm["contributing_span_ids"]) == 21
                report["checks"]["storm_lifecycle_first_flag_at_21"] = storm

                send(span("default-timeout", "default-config", duration=10.001))
                caught_up()
                assert not records("default-config")
                stop(worker)
                worker = start_worker("override", {"SPANQUARRY_ANOMALY_TIMEOUT_CEILING_SECONDS": "10"})
                send(span("override-timeout", "override-config", duration=10.001))
                caught_up()
                timeout = next(r for r in records("override-config") if r["rule"] == "timeouts")
                assert timeout["threshold_snapshot"] == {"ceiling_seconds": 10}
                report["checks"]["override_changes_actual_detection"] = timeout
                stop(worker)

                worker = launch("invalid-config", [sys.executable, "main.py"], ROOT / "worker",
                                {**env, "SPANQUARRY_ANOMALY_TIMEOUT_CEILING_SECONDS": "0"})
                assert worker.wait(timeout=10) != 0
                report["checks"]["invalid_config_rejected"] = True

                previous_checkpoint = store.get("agentscope:worker:last_id")
                worker = start_worker("checkpoint-paused", paused=True)
                send(span("crash-replay-span", "crash-replay", status={"status": "error"}))
                paused_id = wait_for(lambda: store.get("agentscope:verification:checkpoint-paused"), "post-persist checkpoint pause")
                assert store.get("agentscope:worker:last_id") == previous_checkpoint
                assert len(records("crash-replay")) == 1
                worker.kill()
                worker.wait(timeout=5)
                # Only the isolated SpanQuarry worker is killed; ingestion stays available.
                send(span("during-worker-downtime", "worker-isolation"))
                assert not records("worker-isolation")
                worker = start_worker("restart")
                caught_up()
                assert len(records("crash-replay")) == 1
                global_for_trace = [json.loads(m["payload"]) for _, m in store.xrange("agentscope:anomalies")
                                    if json.loads(m["payload"])["trace_id"] == "crash-replay"]
                assert len(global_for_trace) == 1
                assert store.scard("agentscope:anomaly-keys:crash-replay") == 1
                wait_for(lambda: "Duplicate anomaly skipped" in logs["restart"].read_text(encoding="utf-8"), "duplicate skip log")
                report["checks"]["persist_then_kill_then_replay"] = {
                    "previous_checkpoint": previous_checkpoint, "persisted_event_id": paused_id,
                    "checkpoint_after_restart": store.get("agentscope:worker:last_id"),
                    "trace_records": 1, "global_records_for_trace": 1, "dedup_keys": 1,
                    "ingest_while_worker_dead": "accepted and checkpointed after restart"}
                expected_count = sent_count + 3 + 1  # Corrected harness + invalid JSON probe.
                actual_count = store.xlen("agentscope:events")
                assert actual_count == expected_count
                report["checks"]["all_ingested_events_retained"] = {"expected": expected_count, "observed": actual_count}
                metadata_counts = {}
                for _, message in store.xrange("agentscope:anomalies"):
                    finding = json.loads(message["payload"])
                    assert datetime.fromisoformat(finding["detected_at"]).utcoffset() == timedelta(0)
                    ids = finding["contributing_span_ids"]
                    assert isinstance(ids, list) and ids and len(ids) == len(set(ids))
                    assert isinstance(finding["rule_version"], str)
                    assert isinstance(finding["threshold_snapshot"], dict)
                    metadata_counts[finding["rule"]] = metadata_counts.get(finding["rule"], 0) + 1
                assert len(metadata_counts) == 6
                report["checks"]["all_six_rules_persist_metadata"] = metadata_counts
                report["worker_logs"] = {name: path.read_text(encoding="utf-8") for name, path in logs.items() if name != "backend"}
                report["result"] = "PASS"
        finally:
            stop(worker)
            stop(backend)
            for handle in handles:
                handle.close()
            # DB was empty on entry and exclusively owned by this verification run.
            store.flushdb()
            store.close()
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"result": report["result"], "output": str(output),
                      "check_count": len(report["checks"])}))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--redis-url", default="redis://127.0.0.1:6379/12")
    parser.add_argument("--port", type=int, default=8012)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--corpus-result", type=Path, help="Also assert full-corpus heldout parity with Aug-31 baseline")
    args = parser.parse_args()
    verify(args.redis_url, args.port, args.output, args.corpus_result)
