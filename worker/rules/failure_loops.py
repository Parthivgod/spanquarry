from __future__ import annotations

import hashlib
import json
from datetime import datetime
from typing import Any, Dict, Optional

from spanquarry.schema import Span


HistoryRecord = tuple[
    datetime,
    str,
    frozenset[tuple[str, str]],
    Optional[str],
]


class FailureLoopRule:
    """Producer-time window, processed in Redis arrival order (not event-time sorted).

    Pruning uses span.start_time, not worker arrival time. Late/out-of-order events
    may retain future-dated entries or prune history; no lower-age bound/watermark
    is applied. This preserves existing timestamp semantics, not event-time recovery.
    """
    name = "failure_loops"
    version = "1"

    def __init__(self, thresholds: Dict[str, Any]):
        # Frozen synthetic baseline; field calibration remains pending.
        self.count_threshold = thresholds.get("count", 4)
        self.window_seconds = thresholds.get("window_seconds", 60)
        self.history: Dict[tuple[str, str], Dict[str, HistoryRecord]] = {}

    def _legacy_signature(self, span: Span) -> str:
        if span.progress_fingerprint:
            comparison_value = f"hmac:{span.progress_fingerprint}"
        else:
            try:
                comparison_value = json.dumps(span.input, sort_keys=True) if span.input else ""
            except TypeError:
                comparison_value = str(span.input)
        sig_raw = f"{span.name}:{comparison_value}"
        return hashlib.sha256(sig_raw.encode("utf-8")).hexdigest()

    def _record(self, span: Span) -> HistoryRecord:
        if span.progress_fingerprints is not None:
            pairs = frozenset(
                (str(item.key_version), item.digest)
                for item in span.progress_fingerprints
            )
            return (span.start_time, span.name, pairs, None)
        return (span.start_time, span.name, frozenset(), self._legacy_signature(span))

    def evaluate(self, span: Span) -> Optional[Dict[str, Any]]:
        if span.span_type not in ("llm_call", "tool_call"):
            return None

        scope = (span.trace_id, span.agent_id)
        now = span.start_time
        calls = self.history.setdefault(scope, {})
        self.history[scope] = calls = {
            span_id: record
            for span_id, record in calls.items()
            if (now - record[0]).total_seconds() <= self.window_seconds
        }

        # Keep the first comparison snapshot for a logical call. Lifecycle
        # updates and transport replays neither replace nor recount it.
        if span.span_id in calls:
            return None

        current = self._record(span)
        calls[span.span_id] = current
        _timestamp, operation_name, fingerprint_set, legacy_signature = current

        if fingerprint_set:
            ordered_pairs = [
                (str(item.key_version), item.digest)
                for item in (span.progress_fingerprints or [])
            ]
            best_pair: Optional[tuple[str, str]] = None
            best_count = 0
            for pair in ordered_pairs:
                count = sum(
                    1
                    for _ts, prior_name, prior_pairs, _legacy in calls.values()
                    if prior_name == operation_name and pair in prior_pairs
                )
                if count > best_count:
                    best_pair = pair
                    best_count = count
            if best_pair is not None and best_count >= self.count_threshold:
                key_version, digest = best_pair
                return {
                    "reason": (
                        f"Identical call signature seen {best_count} times "
                        f"within {self.window_seconds}s"
                    ),
                    "key_version": key_version,
                    "digest": digest,
                    "count": best_count,
                    "contributing_span_ids": [
                        sid for sid, (_ts, prior_name, prior_pairs, _legacy) in calls.items()
                        if prior_name == operation_name and best_pair in prior_pairs
                    ],
                }
            return None

        if legacy_signature is None:
            # An explicit empty versioned list means unavailable evidence and
            # must not fall back to the shared redaction literal.
            return None

        sig_count = sum(
            1
            for _ts, prior_name, _pairs, prior_legacy in calls.values()
            if prior_name == operation_name and prior_legacy == legacy_signature
        )
        if sig_count >= self.count_threshold:
            return {
                "reason": (
                    f"Identical call signature seen {sig_count} times "
                    f"within {self.window_seconds}s"
                ),
                "signature": legacy_signature,
                "count": sig_count,
                "contributing_span_ids": [
                    sid for sid, (_ts, prior_name, _pairs, prior_legacy) in calls.items()
                    if prior_name == operation_name and prior_legacy == legacy_signature
                ],
            }
        return None
