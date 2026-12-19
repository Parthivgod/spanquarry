"""Check startup failure paths without real AWS calls or stored events."""

import asyncio
from pathlib import Path
import subprocess
import sys

import httpx
import pytest

sys.path.insert(0, str(Path(__file__).parent))
import ingest_preflight


def test_missing_renamed_key_is_actionable_without_network(monkeypatch):
    monkeypatch.delenv("SPANQUARRY_API_KEY", raising=False)
    monkeypatch.setenv("AGENTSCOPE_API_KEY", "legacy-secret")
    with pytest.raises(ingest_preflight.IngestConfigurationError) as error:
        asyncio.run(ingest_preflight.check_ingest())
    assert "AGENTSCOPE_API_KEY" in str(error.value)
    assert "SPANQUARRY_API_KEY" in str(error.value)
    assert "legacy-secret" not in str(error.value)


@pytest.mark.parametrize("status,accepted", [(422, True), (401, False), (500, False), (302, False)])
def test_auth_probe_cannot_write_a_span(monkeypatch, status, accepted):
    key = "private-test-secret"
    monkeypatch.setenv("SPANQUARRY_API_KEY", key)
    monkeypatch.setenv("SPANQUARRY_INGEST_URL", "http://ingest.test/ingest")

    def handler(request):
        assert request.headers["Authorization"] == f"Bearer {key}"
        assert request.content == b"{}"
        return httpx.Response(status, text=key)

    client_class = httpx.AsyncClient
    monkeypatch.setattr(ingest_preflight.httpx, "AsyncClient", lambda **kwargs:
                        client_class(transport=httpx.MockTransport(handler), **kwargs))
    if accepted:
        asyncio.run(ingest_preflight.check_ingest())
    else:
        with pytest.raises(ingest_preflight.IngestConfigurationError) as error:
            asyncio.run(ingest_preflight.check_ingest())
        assert key not in str(error.value)


def test_unreachable_probe_does_not_echo_credentials(monkeypatch):
    monkeypatch.setenv("SPANQUARRY_API_KEY", "private-key")
    monkeypatch.setenv("SPANQUARRY_INGEST_URL", "http://ingest.test/ingest")
    def handler(request):
        raise httpx.ConnectError("private-key in exception", request=request)
    client_class = httpx.AsyncClient
    monkeypatch.setattr(ingest_preflight.httpx, "AsyncClient", lambda **kwargs:
                        client_class(transport=httpx.MockTransport(handler), **kwargs))
    with pytest.raises(ingest_preflight.IngestConfigurationError) as error:
        asyncio.run(ingest_preflight.check_ingest())
    assert "private-key" not in str(error.value)


def test_main_rejects_missing_ingest_key_before_importing_bedrock(monkeypatch):
    monkeypatch.delenv("SPANQUARRY_API_KEY", raising=False)
    monkeypatch.delenv("AWS_ACCESS_KEY_ID", raising=False)
    monkeypatch.delenv("AWS_SECRET_ACCESS_KEY", raising=False)
    result = subprocess.run(
        [sys.executable, str(Path(__file__).with_name("main.py")), "TIMEOUT-003"],
        capture_output=True, text=True, timeout=10,
    )
    assert result.returncode == 2
    assert "SPANQUARRY_API_KEY is missing" in result.stderr
    assert "Traceback" not in result.stderr
