"""Validated environment-based anomaly thresholds (RULES.md Decision #3).

Numeric defaults originate from the synthetic-corpus baseline, not field-optimal
claims. The storm signal now considers only LLM and tool call spans.
The token cumulative window remains a fixed 60 seconds, matching existing behavior.
"""

from copy import deepcopy
import math
import os
from typing import Mapping


DEFAULT_THRESHOLDS = {
    "failure_loops": {"count": 4, "window_seconds": 60},
    "timeouts": {"ceiling_seconds": 30},
    "token_spikes": {"single_call": 8000, "session_rate": 20000},
    "message_storms": {"count": 20, "window_seconds": 5},
}

ENV_PARAMETERS = {
    "SPANQUARRY_ANOMALY_FAILURE_LOOP_COUNT": ("failure_loops", "count", int),
    "SPANQUARRY_ANOMALY_FAILURE_LOOP_WINDOW_SECONDS": ("failure_loops", "window_seconds", float),
    "SPANQUARRY_ANOMALY_TIMEOUT_CEILING_SECONDS": ("timeouts", "ceiling_seconds", float),
    "SPANQUARRY_ANOMALY_TOKEN_SINGLE_CALL": ("token_spikes", "single_call", int),
    "SPANQUARRY_ANOMALY_TOKEN_SESSION_RATE": ("token_spikes", "session_rate", int),
    "SPANQUARRY_ANOMALY_MESSAGE_STORM_COUNT": ("message_storms", "count", int),
    "SPANQUARRY_ANOMALY_MESSAGE_STORM_WINDOW_SECONDS": ("message_storms", "window_seconds", float),
}


def load_thresholds(environ: Mapping[str, str] | None = None) -> dict:
    """Load once at engine creation; reject invalid/non-positive values at startup."""
    source = os.environ if environ is None else environ
    active = deepcopy(DEFAULT_THRESHOLDS)
    for name, (rule, parameter, convert) in ENV_PARAMETERS.items():
        if name not in source:
            continue
        try:
            value = convert(source[name])
        except (ValueError, TypeError) as exc:
            raise ValueError(f"{name} must be a positive {convert.__name__}") from exc
        if not math.isfinite(value) or value <= 0:
            raise ValueError(f"{name} must be finite and greater than zero")
        active[rule][parameter] = value
    return active
