"""Direct rule boundaries and lifecycle/producer-time semantics (PRD §10.1)."""

from datetime import datetime, timedelta, timezone

import pytest

from spanquarry.schema import Span, SpanStatus, TokenUsage
from worker.rules.crashes import CrashRule
from worker.rules.delegation_cycles import DelegationCycleRule
from worker.rules.engine import AnomalyEngine
from worker.rules.failure_loops import FailureLoopRule
from worker.rules.message_storms import MessageStormRule
from worker.rules.timeouts import TimeoutRule
from worker.rules.token_spikes import TokenSpikeRule

BASE = datetime(2026, 9, 12, tzinfo=timezone.utc)


def event(sid="s", offset=0, duration=0, tokens=0, **kwargs):
    start = BASE + timedelta(seconds=offset)
    values = dict(trace_id="t", span_id=sid, span_type="tool_call", name="retry",
                  input={"same": True}, output={"ok": True}, agent_id="a",
                  start_time=start, end_time=start + timedelta(seconds=duration),
                  token_usage=TokenUsage(total_tokens=tokens))
    values.update(kwargs)
    return Span(**values)


@pytest.mark.parametrize("duration,expected", [(30, False), (30.001, True), (-1, False)])
def test_timeout_exact_boundary(duration, expected):
    assert bool(TimeoutRule({}).evaluate(event(duration=duration))) == expected


def test_timeout_active_uses_worker_clock(monkeypatch):
    class Clock:
        @staticmethod
        def now(tz):
            return BASE + timedelta(seconds=30)
    monkeypatch.setattr("worker.rules.timeouts.datetime", Clock)
    rule = TimeoutRule({})
    assert rule.evaluate(event(end_time=None)) is None
    assert rule.evaluate(event(offset=-0.001, end_time=None)) is not None


def test_timeout_lifecycle_and_out_of_order_are_stateless(monkeypatch):
    class Clock:
        @staticmethod
        def now(tz):
            return BASE + timedelta(seconds=30.001)
    monkeypatch.setattr("worker.rules.timeouts.datetime", Clock)
    rule = TimeoutRule({})
    active = event(end_time=None)
    assert rule.evaluate(active) is not None
    assert rule.evaluate(active.model_copy(update={"end_time": BASE + timedelta(seconds=30.001)})) is not None
    assert rule.evaluate(event(duration=-1)) is None
    # Timeout has no counting state; durable dedup is handled by rule/span/trace identity.


@pytest.mark.parametrize("output", [None, "", {}])
def test_crash_empty_llm_only_after_completion(output):
    rule = CrashRule()
    active = event(span_type="llm_call", output=output, end_time=None)
    assert rule.evaluate(active) is None
    assert rule.evaluate(active.model_copy(update={"end_time": BASE})) is not None


def test_crash_structured_tool_status_not_text():
    rule = CrashRule()
    assert rule.evaluate(event(output="HTTP 500 ERROR")) is None
    assert rule.evaluate(event(tool_status="ok", output=None)) is None
    assert rule.evaluate(event(tool_status="error"))["tool_status"] == "error"
    assert rule.evaluate(event(span_type="state_update", tool_status="error")) is None
    assert rule.evaluate(event(status=SpanStatus(status="error"))) is not None


def test_crash_lifecycle_and_out_of_order_are_stateless():
    rule = CrashRule()
    assert rule.evaluate(event(offset=100, tool_status="error", end_time=None))
    assert rule.evaluate(event(offset=0, tool_status="error"))
    assert rule.evaluate(event(offset=-100)) is None


@pytest.mark.parametrize("last,expected", [(60, True), (60.001, False)])
def test_loop_four_at_window_boundary(last, expected):
    rule = FailureLoopRule({})
    for sid, offset in (("a", 0), ("b", 1), ("c", 2)):
        assert rule.evaluate(event(sid, offset)) is None
    result = rule.evaluate(event("d", last))
    assert bool(result) == expected
    if result:
        assert result["contributing_span_ids"] == ["a", "b", "c", "d"]


def test_loop_progress_and_lifecycle_identity():
    rule = FailureLoopRule({})
    for index in range(4):
        span = event(str(index), input={"step": index})
        assert rule.evaluate(span.model_copy(update={"end_time": None})) is None
        assert rule.evaluate(span) is None
    assert rule.evaluate(event("ignored", span_type="state_update")) is None


@pytest.mark.parametrize("tokens,expected", [(8000, False), (8001, True), (0, False)])
def test_token_single_boundary(tokens, expected):
    assert bool(TokenSpikeRule({}).evaluate(event(tokens=tokens))) == expected


def test_token_session_boundary_and_evidence():
    rule = TokenSpikeRule({})
    for index in range(4):
        assert rule.evaluate(event(str(index), tokens=5000)) is None
    result = rule.evaluate(event("fifth", tokens=1))
    assert result["cumulative_tokens"] == 20001
    assert result["contributing_span_ids"] == ["0", "1", "2", "3", "fifth"]
    assert [call["tokens"] for call in result["contributing_calls"]] == [5000, 5000, 5000, 5000, 1]


def test_token_lifecycle_counts_once_latest_usage_replaces():
    rule = TokenSpikeRule({})
    for index in range(3):
        span = event(str(index), tokens=6000, duration=0.1)
        assert rule.evaluate(span.model_copy(update={"end_time": None})) is None
        assert rule.evaluate(span) is None
    assert len(rule.history["t"]) == 3
    result = rule.evaluate(event("3", tokens=2001))
    assert result["cumulative_tokens"] == 20001
    assert rule.evaluate(event("3", tokens=2001)) is None
    assert rule.evaluate(event("3", tokens=1000)) is None


@pytest.mark.parametrize("last,expected", [(60, True), (60.001, False)])
def test_token_producer_window_boundary(last, expected):
    rule = TokenSpikeRule({})
    for index in range(3):
        assert rule.evaluate(event(str(index), tokens=7000 if index < 2 else 6000)) is None
    assert bool(rule.evaluate(event("last", offset=last, tokens=1))) == expected


def test_token_single_exceedance_keeps_existing_early_return():
    rule = TokenSpikeRule({})
    assert rule.evaluate(event(tokens=8001))["tokens"] == 8001
    assert rule.history == {}


@pytest.mark.parametrize("last,expected", [(5, True), (5.001, False)])
def test_storm_first_flag_at_21_and_window_boundary(last, expected):
    rule = MessageStormRule({})
    for index in range(20):
        assert rule.evaluate(event(str(index))) is None
    result = rule.evaluate(event("21", offset=last))
    assert bool(result) == expected
    if result:
        assert result["event_count"] == 21
        assert len(result["contributing_span_ids"]) == 21


def test_storm_lifecycle_counts_once():
    rule = MessageStormRule({})
    for index in range(20):
        span = event(str(index))
        assert rule.evaluate(span.model_copy(update={"end_time": None})) is None
        assert rule.evaluate(span) is None
    assert len(rule.history["t"]) == 20
    assert rule.evaluate(event("21"))["event_count"] == 21
    assert rule.evaluate(event("21")) is None


def test_storm_excludes_framework_spans_and_labels_call_scope():
    rule = MessageStormRule({})
    for index in range(30):
        assert rule.evaluate(event(f"framework-{index}", span_type="state_update")) is None
    for index in range(20):
        assert rule.evaluate(event(f"call-{index}", span_type="llm_call")) is None
    result = rule.evaluate(event("call-20", span_type="tool_call"))
    assert result["event_count"] == 21
    assert result["signal_scope"] == "llm_tool_calls"
    assert len(result["contributing_span_ids"]) == 21
    assert all(sid.startswith("call-") for sid in result["contributing_span_ids"])


def test_timeout_scope_metadata_is_enclosing_span():
    result = TimeoutRule({}).evaluate(event("root", name="LangGraph", span_type="delegation", duration=31))
    assert result["scope_name"] == "LangGraph"
    assert result["scope_span_type"] == "delegation"
    assert result["scope_parent_span_id"] is None


@pytest.mark.parametrize("kind", ["loop", "storm", "token"])
def test_out_of_order_preserves_existing_future_timestamp_retention(kind):
    rule = {"loop": FailureLoopRule({"count": 2}),
            "storm": MessageStormRule({"count": 1}),
            "token": TokenSpikeRule({"session_rate": 1})}[kind]
    rule.evaluate(event("future", offset=100, tokens=1))
    result = rule.evaluate(event("late", offset=0, tokens=1))
    assert result is not None  # Negative age is retained; no new watermark policy.


def test_rules_do_not_merge_independent_traces():
    rules = [FailureLoopRule({"count": 2}), MessageStormRule({"count": 1}),
             TokenSpikeRule({"session_rate": 1})]
    for rule in rules:
        assert rule.evaluate(event("a", tokens=1, trace_id="first")) is None
        assert rule.evaluate(event("b", tokens=1, trace_id="second")) is None


def test_cycle_requires_a_b_a_and_has_full_span_path():
    rule = DelegationCycleRule()
    a = event("a", span_type="delegation", agent_id="A")
    b = event("b", span_type="delegation", agent_id="B", parent_span_id="a")
    back = event("back", span_type="delegation", agent_id="A", parent_span_id="b")
    assert rule.evaluate(a) is None
    assert rule.evaluate(a.model_copy(update={"end_time": None})) is None
    assert rule.evaluate(b) is None
    result = rule.evaluate(back)
    assert result["path"] == ["A", "B", "A"]
    assert result["contributing_span_ids"] == ["a", "b", "back"]


def test_cycle_unknown_parent_not_retroactively_reordered():
    rule = DelegationCycleRule()
    assert rule.evaluate(event("child", agent_id="A", parent_span_id="parent")) is None
    assert rule.evaluate(event("parent", agent_id="A", offset=-10)) is None
    assert rule.evaluate(event("child", agent_id="A", parent_span_id="parent"))


def test_cross_rule_cofiring_metadata_is_worker_utc():
    start = datetime.now(timezone.utc)
    result = AnomalyEngine().evaluate(event(tokens=8001, duration=30.001,
                                            status=SpanStatus(status="error")))
    assert {finding["rule"] for finding in result} == {"crashes", "timeouts", "token_spikes"}
    end = datetime.now(timezone.utc)
    for finding in result:
        detected = datetime.fromisoformat(finding["detected_at"])
        assert start <= detected <= end
        assert detected.utcoffset() == timedelta(0)
        assert finding["contributing_span_ids"] == ["s"]
        assert finding["is_anomaly"] is True
        assert isinstance(finding["rule_version"], str)
    assert next(f for f in result if f["rule"] == "crashes")["threshold_snapshot"] == {}
    assert next(f for f in result if f["rule"] == "token_spikes")["threshold_snapshot"]["window_seconds"] == 60
