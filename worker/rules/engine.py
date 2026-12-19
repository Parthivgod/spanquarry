from typing import List, Dict, Any
from spanquarry.schema import Span
import logging
from copy import deepcopy
from datetime import datetime, timezone
from worker.config import DEFAULT_THRESHOLDS, load_thresholds

logger = logging.getLogger(__name__)

# Numeric defaults originate from the repository's synthetic corpus. The storm
# signal scope changed after the SWE-bench replay; field validation is pending.
THRESHOLDS = deepcopy(DEFAULT_THRESHOLDS)  # Offline evaluation baseline, never env-mutated.

class AnomalyEngine:
    def __init__(self):
        self.thresholds = load_thresholds()
        # We instantiate the rules here.
        # They will maintain their own state.
        from .crashes import CrashRule
        from .failure_loops import FailureLoopRule
        from .timeouts import TimeoutRule
        from .token_spikes import TokenSpikeRule
        from .message_storms import MessageStormRule
        from .delegation_cycles import DelegationCycleRule

        self.rules = [
            CrashRule(),
            FailureLoopRule(self.thresholds["failure_loops"]),
            TimeoutRule(self.thresholds["timeouts"]),
            TokenSpikeRule(self.thresholds["token_spikes"]),
            MessageStormRule(self.thresholds["message_storms"]),
            DelegationCycleRule(),
        ]
        self.active_configuration = {rule.name: self._threshold_snapshot(rule.name) for rule in self.rules}

    def evaluate(self, span: Span) -> List[Dict[str, Any]]:
        """
        Evaluates a span against all rules.
        Returns a list of anomaly payloads if any rules trigger.
        """
        anomalies = []
        for rule in self.rules:
            try:
                result = rule.evaluate(span)
                if result:
                    anomalies.append({
                        "rule": rule.name,
                        "span_id": span.span_id,
                        "trace_id": span.trace_id,
                        "agent_id": span.agent_id,
                        "details": result,
                        "detected_at": datetime.now(timezone.utc).isoformat(),
                        "contributing_span_ids": result.get("contributing_span_ids", [span.span_id]),
                        "rule_version": rule.version,
                        "threshold_snapshot": self._threshold_snapshot(rule.name),
                        "is_anomaly": True,
                    })
            except Exception as e:
                logger.error(f"Error evaluating rule {rule.name}: {e}")
                # Fail silent on rule evaluation error
        return anomalies

    def _threshold_snapshot(self, rule_name: str) -> Dict[str, Any]:
        snapshot = deepcopy(self.thresholds.get(rule_name, {}))
        if rule_name == "token_spikes":
            snapshot["window_seconds"] = 60
        return snapshot
