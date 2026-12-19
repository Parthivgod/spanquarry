import pytest

from worker.config import DEFAULT_THRESHOLDS, ENV_PARAMETERS, load_thresholds
from worker.rules.engine import AnomalyEngine, THRESHOLDS
from worker.tests.test_rule_boundaries import event


def test_default_thresholds_are_unchanged_and_not_shared():
    loaded = load_thresholds({})
    assert loaded == THRESHOLDS == DEFAULT_THRESHOLDS
    loaded["timeouts"]["ceiling_seconds"] = 1
    assert DEFAULT_THRESHOLDS["timeouts"]["ceiling_seconds"] == 30


@pytest.mark.parametrize("name,setting", ENV_PARAMETERS.items())
def test_each_supported_environment_override(name, setting):
    rule, param, convert = setting
    assert load_thresholds({name: "2"})[rule][param] == convert("2")


@pytest.mark.parametrize("value", ["0", "-1", "nan", "inf", "", "nonsense"])
def test_invalid_configuration_rejects_worker_startup(value):
    with pytest.raises(ValueError):
        load_thresholds({"SPANQUARRY_ANOMALY_TIMEOUT_CEILING_SECONDS": value})


def test_fractional_counts_are_invalid():
    with pytest.raises(ValueError):
        load_thresholds({"SPANQUARRY_ANOMALY_FAILURE_LOOP_COUNT": "2.5"})


def test_engine_uses_actual_override_and_snapshot(monkeypatch):
    monkeypatch.setenv("SPANQUARRY_ANOMALY_TIMEOUT_CEILING_SECONDS", "10")
    anomalies = AnomalyEngine().evaluate(event(duration=10.001))
    timeout = next(f for f in anomalies if f["rule"] == "timeouts")
    assert timeout["threshold_snapshot"] == {"ceiling_seconds": 10}
    assert THRESHOLDS["timeouts"]["ceiling_seconds"] == 30
