"""
SpanQuarry SDK — Lightweight Observability & Telemetry for Multi-Agent Systems.

This package provides zero-rewrite and decorator-based instrumentation for tracking agent runs,
tool calls, LLM invocations, and state updates with live visualization and anomaly detection.

Integration Paths:
------------------
1. Flow 1: LangGraph Integration (Zero-Rewrite Callback Path)
   For agents built using LangGraph / LangChain, attach `LangGraphAdapter` to your graph's
   callback handlers without modifying any inner agent logic:

   >>> from spanquarry import LangGraphAdapter
   >>> adapter = LangGraphAdapter(agent_id="my-langgraph-agent", trace_id="trace-123")
   >>> graph.invoke(input_data, config={"callbacks": [adapter]})

2. Flow 2: Custom / Decorator Integration Path
   For custom Python agents, use `@trace` delegation boundaries for agent functions/methods
   and `patch()` to intercept LLM API calls. Patched calls inherit the active agent, parent,
   delegation chain, and hop through context variables:

   >>> import spanquarry
   >>> spanquarry.patch()  # Intercept supported LLM completion calls
   >>>
   >>> @spanquarry.trace(name="researcher", span_type="delegation")
   ... def research(query: str):
   ...     return openai_client.chat.completions.create(...)

Public Entry Points:
-------------------
- LangGraphAdapter : Callback tracer for LangGraph / LangChain workflows (Flow 1).
- trace            : Decorator for custom functions / tool calls / agent nodes (Flow 2).
- patch            : Automatic monkey-patcher for LLM client libraries (Flow 2).
- Span             : Core telemetry Pydantic model for a single operation/event.
- Trace            : Aggregated Pydantic model representing a sequence of spans.
- TokenUsage       : Telemetry model for prompt, completion, and total token counters.
- SpanStatus       : Telemetry model for status ("success" | "error") and exception details.
"""

from spanquarry.schema import Span, Trace, TokenUsage, SpanStatus

# Lazy imports for modules with optional heavy dependencies (langchain_core,
# openai, httpx).  The backend and worker containers only need schema.py and
# must not be forced to install the full SDK dependency tree.
def __getattr__(name: str):
    if name == "trace":
        from spanquarry.trace import trace as _trace
        return _trace
    if name == "LangGraphAdapter":
        from spanquarry.adapters.langgraph import LangGraphAdapter as _LGA
        return _LGA
    if name == "patch":
        from spanquarry.patch import patch as _patch
        return _patch
    raise AttributeError(f"module 'spanquarry' has no attribute {name!r}")

__all__ = [
    "Span",
    "Trace",
    "TokenUsage",
    "SpanStatus",
    "trace",
    "LangGraphAdapter",
    "patch",
]

