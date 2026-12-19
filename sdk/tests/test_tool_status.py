from datetime import datetime, timezone
import uuid

import pytest
from pydantic import ValidationError
from langchain_core.tracers.schemas import Run

from spanquarry.adapters.langgraph import LangGraphAdapter
from spanquarry.schema import Span
from worker.rules.crashes import CrashRule


def run(outputs=None, **kwargs):
    return Run(id=uuid.uuid4(), name="http-tool", run_type="tool",
               start_time=datetime.now(timezone.utc), inputs={}, outputs=outputs, **kwargs)


@pytest.mark.parametrize("code,expected", [(199, "error"), (200, "ok"), (299, "ok"),
                                           (300, "error"), (404, "error"), (503, "error")])
@pytest.mark.parametrize("nested", [False, True])
def test_adapter_maps_explicit_http_response_status(code, expected, nested):
    output = {"status_code": code}
    if nested:
        output = {"output": output}
    span = LangGraphAdapter(agent_id="a", trace_id="t")._convert_run_to_span(run(output))
    assert span.tool_status == expected
    assert span.status.status == "success"  # Response status, not thrown exception.
    assert bool(CrashRule().evaluate(span)) == (expected == "error")


@pytest.mark.parametrize("output", [{"output": "HTTP 500 error"}, {"status_code": "500"},
                                   {"status_code": True}, {"status_code": 999}, {},
                                   {"tool_status": []}])
def test_no_text_heuristics_or_malformed_status(output):
    span = LangGraphAdapter(agent_id="a", trace_id="t")._convert_run_to_span(run(output))
    assert span.tool_status is None


def test_tool_exception_overrides_ok_response():
    span = LangGraphAdapter(agent_id="a", trace_id="t")._convert_run_to_span(
        run({"tool_status": "ok"}, error="failed"))
    assert span.tool_status == "error"
    assert span.status.status == "error"


def test_metadata_response_status_and_backward_compatible_default():
    adapter = LangGraphAdapter(agent_id="a", trace_id="t")
    span = adapter._convert_run_to_span(run(extra={"metadata": {"status_code": 503}}))
    assert span.tool_status == "error"
    payload = span.model_dump()
    payload.pop("tool_status")
    assert Span.model_validate(payload).tool_status is None
    with pytest.raises(ValidationError):
        Span.model_validate({**payload, "tool_status": "unknown"})


def test_non_tool_status_is_not_populated():
    llm = Run(id=uuid.uuid4(), name="llm", run_type="llm", inputs={},
              start_time=datetime.now(timezone.utc), outputs={"status_code": 500})
    assert LangGraphAdapter(agent_id="a", trace_id="t")._convert_run_to_span(llm).tool_status is None
