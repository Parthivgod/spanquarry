from typing import Optional, Dict, Any
from spanquarry.schema import Span
from datetime import datetime

class TokenSpikeRule:
    """Producer-time cumulative window; one latest-arrival observation per span ID.

    Pruning uses span.end_time or span.start_time, not worker arrival time. Late or
    out-of-order producer timestamps can affect pruning even with ordered Redis
    delivery. Future-dated observations remain (no lower-age bound/watermark).
    Single-call exceedances still return before contributing to the session window.
    """
    name = "token_spikes"
    version = "3"

    def __init__(self, thresholds: Dict[str, Any]):
        # Frozen baseline validated on the synthetic corpus; field tuning remains pending.
        self.single_call = thresholds.get("single_call", 8000)
        self.session_rate = thresholds.get("session_rate", 20000)
        
        # trace_id -> span_id -> (producer timestamp, latest token usage, name, type)
        self.history: Dict[str, Dict[str, tuple[datetime, int, str, str]]] = {}

    def evaluate(self, span: Span) -> Optional[Dict[str, Any]]:
        if not span.token_usage or not span.token_usage.total_tokens:
            return None

        tokens = span.token_usage.total_tokens
        
        # Rule 1: Single call > single_call threshold
        if tokens > self.single_call:
            return {
                "reason": f"Single call token usage ({tokens}) exceeded threshold ({self.single_call})",
                "tokens": tokens,
                "contributing_span_ids": [span.span_id],
                "contributing_calls": [{"span_id": span.span_id, "name": span.name,
                                        "span_type": span.span_type, "tokens": tokens}],
            }

        # Rule 2: Session cumulative > session_rate (tokens/min)
        trace_id = span.trace_id
        now = span.end_time or span.start_time

        if trace_id not in self.history:
            self.history[trace_id] = {}

        # Prune older than 1 minute (60s)
        self.history[trace_id] = calls = {
            sid: (t, tok, name, span_type)
            for sid, (t, tok, name, span_type) in self.history[trace_id].items()
            if (now - t).total_seconds() <= 60
        }
        previous = calls.get(span.span_id)
        calls[span.span_id] = (now, tokens, span.name, span.span_type)
        if previous == calls[span.span_id]:
            return None

        # Calculate sum
        cumulative_tokens = sum(tok for _, tok, _, _ in calls.values())

        if cumulative_tokens > self.session_rate:
            return {
                "reason": f"Cumulative token usage ({cumulative_tokens}) in the last minute exceeded threshold ({self.session_rate})",
                "cumulative_tokens": cumulative_tokens,
                "contributing_span_ids": list(calls),
                "contributing_calls": [
                    {"span_id": sid, "name": name, "span_type": span_type, "tokens": tok}
                    for sid, (_, tok, name, span_type) in calls.items()
                ],
            }

        return None
