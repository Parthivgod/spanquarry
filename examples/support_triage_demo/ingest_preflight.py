"""Demo startup checks; never change the SDK's fail-silent delivery behavior."""

import os

import httpx


class IngestConfigurationError(RuntimeError):
    pass


async def check_ingest() -> None:
    """Check ingestion auth without writing a span or calling a model."""
    key = os.environ.get("SPANQUARRY_API_KEY")
    if not key:
        legacy_hint = (
            " AGENTSCOPE_API_KEY is set, but the renamed SDK uses SPANQUARRY_API_KEY."
            if os.environ.get("AGENTSCOPE_API_KEY") else ""
        )
        raise IngestConfigurationError(
            "SPANQUARRY_API_KEY is missing. Set it to the running backend's key "
            "in this PowerShell session; the documented local stack uses test-key."
            + legacy_hint
        )
    url = os.environ.get("SPANQUARRY_INGEST_URL") or "http://localhost:8000/ingest"
    try:
        async with httpx.AsyncClient(timeout=5.0, follow_redirects=False) as client:
            # {} cannot validate as a Span. Auth success therefore returns 422
            # before any Redis write; unauthorized requests return 401 instead.
            response = await client.post(
                url, json={}, headers={"Authorization": f"Bearer {key}"}
            )
    except (httpx.HTTPError, httpx.InvalidURL, ValueError):
        # Do not echo exception text, URLs, response bodies or credentials.
        raise IngestConfigurationError(
            "Could not reach ingestion. Check SPANQUARRY_INGEST_URL and the local "
            "backend/Nginx service. No Bedrock call was made."
        ) from None
    if response.status_code == 401:
        raise IngestConfigurationError(
            "Ingestion rejected SPANQUARRY_API_KEY (401). Use the same key as the "
            "running backend and set it in this session. No Bedrock call was made."
        )
    if response.status_code != 422:
        raise IngestConfigurationError(
            f"Unexpected ingestion preflight status {response.status_code}. "
            "Check SPANQUARRY_INGEST_URL and backend configuration. "
            "No Bedrock call was made."
        )
