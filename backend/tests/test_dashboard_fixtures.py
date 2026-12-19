import json
from collections import Counter
from pathlib import Path

from spanquarry.schema import Span


DATA_DIR = Path(__file__).resolve().parents[2] / "dashboard" / "src" / "data"


def test_bundled_replay_spans_match_the_canonical_schema():
    replay = json.loads((DATA_DIR / "replayTrace.json").read_text(encoding="utf-8"))
    spans = [Span(**payload) for payload in replay["spans"]]

    assert replay["trace_id"] == "fixture-support-triage-2026-09-03"
    assert len(spans) == 4
    assert all(span.trace_id == replay["trace_id"] for span in spans)
    assert len(replay["anomalies"]) == 1


def test_simulation_uses_canonical_lifecycle_pairs_and_one_ws_anomaly():
    frames = json.loads((DATA_DIR / "simulatedTraceEvents.json").read_text(encoding="utf-8"))
    span_payloads = [frame["payload"] for frame in frames if frame["kind"] == "span"]
    anomaly_payloads = [frame["payload"] for frame in frames if frame["kind"] == "anomaly"]
    spans = [Span(**payload) for payload in span_payloads]
    lifecycle_counts = Counter(span.span_id for span in spans)

    assert len(spans) == 8
    assert set(lifecycle_counts.values()) == {2}
    for span_id in lifecycle_counts:
        versions = [span for span in spans if span.span_id == span_id]
        assert versions[0].end_time is None
        assert versions[1].end_time is not None

    assert len(anomaly_payloads) == 1
    anomaly = anomaly_payloads[0]
    assert anomaly["is_anomaly"] is True
    assert anomaly["rule"] == "token_spikes"
    assert anomaly["span_id"] in lifecycle_counts
    assert anomaly["trace_id"] == spans[0].trace_id
