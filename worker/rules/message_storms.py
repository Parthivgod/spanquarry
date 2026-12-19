from typing import Optional, Dict, Any
from spanquarry.schema import Span
from datetime import datetime

class MessageStormRule:
    """Count distinct LLM/tool calls in a trace-level producer-time window.

    The window uses producer span.start_time in Redis arrival order, not worker
    arrival time. Late/out-of-order timestamps affect pruning; future-dated entries
    are retained (no lower-age bound/watermark). Lifecycle updates count once.
    """
    name = "message_storms"
    version = "3"

    def __init__(self, thresholds: Dict[str, Any]):
        # Retain the numeric baseline while narrowing the counted span types.
        self.count = thresholds.get("count", 20)
        self.window_seconds = thresholds.get("window_seconds", 5)
        
        # trace_id -> span_id -> producer start timestamp
        self.history: Dict[str, Dict[str, datetime]] = {}

    def evaluate(self, span: Span) -> Optional[Dict[str, Any]]:
        # Routing, prompt formatting, parsing, and delegation are framework
        # activity. They must not turn a few actual calls into a "storm".
        if span.span_type not in ("llm_call", "tool_call"):
            return None

        trace_id = span.trace_id
        now = span.start_time

        if trace_id not in self.history:
            self.history[trace_id] = {}

        # Prune old events
        self.history[trace_id] = calls = {
            sid: t for sid, t in self.history[trace_id].items()
            if (now - t).total_seconds() <= self.window_seconds
        }
        previous = calls.get(span.span_id)
        calls[span.span_id] = now
        if previous == now:
            return None

        event_count = len(self.history[trace_id])

        if event_count > self.count:
            return {
                "reason": f"Call storm detected: {event_count} LLM/tool calls in the last {self.window_seconds}s (threshold {self.count})",
                "event_count": event_count,
                "signal_scope": "llm_tool_calls",
                "window_seconds": self.window_seconds,
                "contributing_span_ids": list(calls),
            }

        return None
