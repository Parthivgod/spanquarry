import asyncio
import logging
import os
import threading
from typing import Optional, Sequence

import httpx

from spanquarry.config import SPANQUARRY_API_KEY, SPANQUARRY_INGEST_URL, is_redaction_enabled
from spanquarry.privacy import (
    ProgressFingerprintKeyManager,
    get_progress_fingerprint_key_manager,
)
from spanquarry.schema import ProgressFingerprint, Span

logger = logging.getLogger(__name__)


def _prepare_span_for_send(
    span: Span,
    *,
    key_manager: Optional[ProgressFingerprintKeyManager] = None,
    frozen_fingerprints: Optional[Sequence[ProgressFingerprint]] = None,
) -> Span:
    """Return a frozen wire-safe copy; never mutate the host application's span."""
    if not is_redaction_enabled():
        return span

    if frozen_fingerprints is not None:
        fingerprints = [item.model_copy(deep=True) for item in frozen_fingerprints]
    elif span.progress_fingerprints is not None:
        fingerprints = [item.model_copy(deep=True) for item in span.progress_fingerprints]
    else:
        manager = key_manager or get_progress_fingerprint_key_manager()
        fingerprints = [
            ProgressFingerprint(key_version=version, digest=digest)
            for version, digest in manager.compute_progress_fingerprints(span.input)
        ]

    return span.model_copy(
        update={
            "input": "[REDACTED]",
            "output": "[REDACTED]",
            "progress_fingerprint": fingerprints[0].digest if fingerprints else None,
            "progress_fingerprints": fingerprints,
        },
        deep=True,
    )


class AsyncEventSender:
    def __init__(
        self,
        max_retries: int = 3,
        initial_backoff: float = 0.5,
        backoff_factor: float = 2.0,
        *,
        key_manager: Optional[ProgressFingerprintKeyManager] = None,
    ):
        self.queue = asyncio.Queue()
        self.client = httpx.AsyncClient(timeout=5.0)
        self.task: Optional[asyncio.Task] = None
        self.max_retries = max_retries
        self.initial_backoff = initial_backoff
        self.backoff_factor = backoff_factor
        self.key_manager = key_manager or get_progress_fingerprint_key_manager()
        self._snapshot_lock = threading.RLock()
        self._fingerprint_snapshots: dict[str, tuple[ProgressFingerprint, ...]] = {}

    def _start_task_if_needed(self):
        if self.task is None or self.task.done():
            try:
                loop = asyncio.get_running_loop()
                self.task = loop.create_task(self._worker())
            except RuntimeError:
                pass

    def _prepare_before_enqueue(self, span: Span) -> Span:
        if not is_redaction_enabled():
            return span
        with self._snapshot_lock:
            frozen = self._fingerprint_snapshots.get(span.span_id)
            prepared = _prepare_span_for_send(
                span,
                key_manager=self.key_manager,
                frozen_fingerprints=frozen,
            )
            if frozen is None and prepared.end_time is None:
                self._fingerprint_snapshots[span.span_id] = tuple(
                    item.model_copy(deep=True)
                    for item in (prepared.progress_fingerprints or [])
                )
            if prepared.end_time is not None:
                self._fingerprint_snapshots.pop(span.span_id, None)
            return prepared

    async def _worker(self):
        while True:
            span = await self.queue.get()
            try:
                headers = {}
                api_key = os.environ.get("SPANQUARRY_API_KEY") or SPANQUARRY_API_KEY
                ingest_url = os.environ.get("SPANQUARRY_INGEST_URL") or SPANQUARRY_INGEST_URL
                if api_key:
                    headers["Authorization"] = f"Bearer {api_key}"

                payload = span.model_dump(mode="json")
                for attempt in range(self.max_retries + 1):
                    try:
                        res = await self.client.post(ingest_url, json=payload, headers=headers)
                        if res.status_code < 400:
                            break
                        if 400 <= res.status_code < 500:
                            logger.warning(
                                "SpanQuarry post failed with client error %s for span %s. Dropping span.",
                                res.status_code,
                                span.span_id,
                            )
                            break
                        res.raise_for_status()
                    except (httpx.TimeoutException, httpx.RequestError, httpx.HTTPStatusError) as exc:
                        if attempt < self.max_retries:
                            backoff = self.initial_backoff * (self.backoff_factor ** attempt)
                            logger.warning(
                                "SpanQuarry transient send failure (attempt %s/%s) for span %s: %s. Retrying in %.2fs...",
                                attempt + 1,
                                self.max_retries + 1,
                                span.span_id,
                                exc,
                                backoff,
                            )
                            await asyncio.sleep(backoff)
                        else:
                            logger.warning(
                                "SpanQuarry send retries exhausted for span %s after %s attempts: %s",
                                span.span_id,
                                self.max_retries + 1,
                                exc,
                            )
            except Exception as exc:
                logger.warning("SpanQuarry failed to send span %s: %s", span.span_id, exc)
            finally:
                self.queue.task_done()

    def send(self, span: Span):
        try:
            prepared = self._prepare_before_enqueue(span)
            self._start_task_if_needed()
            self.queue.put_nowait(prepared)
        except Exception as exc:
            # Preparation failures must never enqueue a plaintext fallback.
            logger.warning("SpanQuarry failed to enqueue span %s: %s", span.span_id, exc)


sender = AsyncEventSender()
