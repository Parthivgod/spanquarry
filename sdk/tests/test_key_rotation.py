from datetime import datetime, timedelta, timezone
from uuid import UUID

import pytest
from pydantic import ValidationError

from spanquarry.config import reset_redaction_config, set_redaction_enabled
from spanquarry.privacy import ProgressFingerprintKeyManager, RotationInGraceError
from spanquarry.schema import ProgressFingerprint, Span
from spanquarry.sender import AsyncEventSender, _prepare_span_for_send
from worker.rules.failure_loops import FailureLoopRule


class ManualClock:
    def __init__(self) -> None:
        self.now_ns = 0

    def __call__(self) -> int:
        return self.now_ns


class ManualTimer:
    created = []

    def __init__(self, _seconds, callback, args=()) -> None:
        self.callback = callback
        self.args = args
        self.daemon = False
        self.created.append(self)

    def start(self) -> None:
        pass

    def fire(self) -> None:
        self.callback(*self.args)


def manager(clock: ManualClock) -> ProgressFingerprintKeyManager:
    versions = iter([UUID(int=index) for index in range(1, 20)])
    keys = iter(bytes([index]) * 32 for index in range(1, 20))
    ManualTimer.created = []
    return ProgressFingerprintKeyManager(
        grace_seconds=60,
        clock_ns=clock,
        key_factory=lambda _size: next(keys),
        version_factory=lambda: next(versions),
        timer_factory=ManualTimer,
    )


def span(span_id: str, offset: int, value="same", *, completed=False) -> Span:
    start = datetime(2026, 9, 7, tzinfo=timezone.utc) + timedelta(seconds=offset)
    return Span(
        trace_id="rotation-trace",
        span_id=span_id,
        span_type="tool_call",
        name="retry_upstream",
        input={"value": value},
        output=None,
        start_time=start,
        end_time=start + timedelta(milliseconds=1) if completed else None,
        agent_id="agent-0",
    )


@pytest.fixture(autouse=True)
def redaction_enabled():
    set_redaction_enabled(True)
    yield
    reset_redaction_config()


def test_grace_boundary_timer_and_single_previous_key():
    clock = ManualClock()
    key_manager = manager(clock)
    original = key_manager.current_version
    current = key_manager.rotate_redaction_key()
    assert current != original
    assert len(key_manager.compute_progress_fingerprints("x")) == 2

    with pytest.raises(RotationInGraceError):
        key_manager.rotate_redaction_key()
    assert key_manager.current_version == current

    clock.now_ns = 60_000_000_000 - 1
    assert len(key_manager.compute_progress_fingerprints("x")) == 2
    clock.now_ns = 60_000_000_000
    assert len(key_manager.compute_progress_fingerprints("x")) == 1
    ManualTimer.created[0].fire()
    assert not key_manager.has_previous_key

    next_version = key_manager.rotate_redaction_key()
    assert next_version != current
    assert len(key_manager.compute_progress_fingerprints("x")) == 2


def test_sender_freezes_first_lifecycle_fingerprints_across_rotation():
    clock = ManualClock()
    key_manager = manager(clock)
    event_sender = AsyncEventSender(key_manager=key_manager)
    first = event_sender._prepare_before_enqueue(span("logical-call", 0))
    old_version = str(first.progress_fingerprints[0].key_version)
    key_manager.rotate_redaction_key()
    completed = event_sender._prepare_before_enqueue(
        span("logical-call", 0, completed=True)
    )
    assert completed.progress_fingerprints == first.progress_fingerprints
    assert str(completed.progress_fingerprints[0].key_version) == old_version
    assert "logical-call" not in event_sender._fingerprint_snapshots


def test_rotation_spanning_episode_matches_previous_version_once():
    clock = ManualClock()
    key_manager = manager(clock)
    rule = FailureLoopRule({"count": 4, "window_seconds": 60})
    findings = []
    first_version = None
    for index in range(4):
        prepared = _prepare_span_for_send(span(f"call-{index}", index), key_manager=key_manager)
        round_tripped = Span.model_validate_json(prepared.model_dump_json())
        if first_version is None:
            first_version = str(round_tripped.progress_fingerprints[0].key_version)
        finding = rule.evaluate(round_tripped)
        if finding:
            findings.append(finding)
        if index == 0:
            key_manager.rotate_redaction_key()
        clock.now_ns += 1_000_000_000
    assert len(findings) == 1
    assert findings[0]["count"] == 4
    assert findings[0]["key_version"] == first_version


def test_explicit_empty_versioned_list_never_matches_redaction_literal():
    rule = FailureLoopRule({"count": 2, "window_seconds": 60})
    for index in range(4):
        unavailable = span(f"none-{index}", index).model_copy(
            update={
                "input": "[REDACTED]",
                "progress_fingerprint": None,
                "progress_fingerprints": [],
            }
        )
        assert rule.evaluate(unavailable) is None


def test_versioned_schema_rejects_bad_or_duplicate_entries():
    valid_version = UUID(int=1)
    with pytest.raises(ValidationError):
        ProgressFingerprint(key_version=valid_version, digest="ABC")
    payload = span("bad", 0).model_dump(mode="json")
    payload["progress_fingerprints"] = [
        {"key_version": str(valid_version), "digest": "a" * 32},
        {"key_version": str(valid_version), "digest": "b" * 32},
    ]
    with pytest.raises(ValidationError):
        Span.model_validate(payload)


def test_equal_digest_text_under_distinct_versions_does_not_match():
    rule = FailureLoopRule({"count": 2, "window_seconds": 60})
    digest = "a" * 32
    first = span("v1", 0).model_copy(
        update={
            "input": "[REDACTED]",
            "progress_fingerprints": [
                ProgressFingerprint(key_version=UUID(int=1), digest=digest)
            ],
        }
    )
    second = span("v2", 1).model_copy(
        update={
            "input": "[REDACTED]",
            "progress_fingerprints": [
                ProgressFingerprint(key_version=UUID(int=2), digest=digest)
            ],
        }
    )
    assert rule.evaluate(first) is None
    assert rule.evaluate(second) is None
