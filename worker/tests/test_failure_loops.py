from datetime import datetime, timedelta, timezone

from spanquarry.schema import Span
from worker.rules.failure_loops import FailureLoopRule


BASE = datetime(2026, 8, 31, tzinfo=timezone.utc)


def span(trace_id: str, span_id: str, offset: int = 0, completed: bool = False) -> Span:
    return Span(
        trace_id=trace_id,
        span_id=span_id,
        span_type="tool_call",
        name="retry-tool",
        input={"same": True},
        output={"ok": True} if completed else None,
        start_time=BASE + timedelta(seconds=offset),
        end_time=BASE + timedelta(seconds=offset + 1) if completed else None,
        agent_id="shared-agent",
    )


def test_identical_calls_in_different_traces_do_not_merge():
    rule = FailureLoopRule({"count": 4, "window_seconds": 60})
    for index in range(4):
        assert rule.evaluate(span(f"trace-{index}", f"call-{index}", index)) is None


def test_lifecycle_versions_count_once_and_emit_once():
    rule = FailureLoopRule({"count": 4, "window_seconds": 60})
    for index in range(3):
        active = span("one-trace", f"call-{index}", index)
        assert rule.evaluate(active) is None
        assert rule.evaluate(active.model_copy(update={"end_time": active.start_time + timedelta(seconds=1)})) is None

    fourth = span("one-trace", "call-3", 3)
    assert rule.evaluate(fourth) is not None
    assert rule.evaluate(fourth.model_copy(update={"end_time": fourth.start_time + timedelta(seconds=1)})) is None


def test_versioned_loop_keeps_contributors_across_rotation_and_lifecycle():
    from worker.rules.engine import AnomalyEngine

    old_version = "00000000-0000-0000-0000-000000000001"
    new_version = "00000000-0000-0000-0000-000000000002"
    engine = AnomalyEngine()
    finding = None
    for index in range(4):
        pairs = [{"key_version": old_version, "digest": "a" * 32}]
        if index >= 2:
            pairs.insert(0, {"key_version": new_version, "digest": "b" * 32})
        event = Span.model_validate({
            **span("rotation-contributors", f"call-{index}", index).model_dump(),
            "input": "[REDACTED]",
            "progress_fingerprints": pairs,
        })
        loops = [f for f in engine.evaluate(event) if f["rule"] == "failure_loops"]
        if index < 3:
            assert loops == []
        else:
            assert len(loops) == 1
            finding = loops[0]
        completed = event.model_copy(update={"end_time": event.start_time + timedelta(seconds=1)})
        assert not any(f["rule"] == "failure_loops" for f in engine.evaluate(completed))

    assert finding["contributing_span_ids"] == [f"call-{i}" for i in range(4)]
    assert finding["details"]["key_version"] == old_version
    assert finding["details"]["count"] == 4
