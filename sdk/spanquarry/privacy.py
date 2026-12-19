"""Client-local privacy helpers for redaction-safe progress comparison."""

from __future__ import annotations

import hashlib
import hmac
import json
import secrets
import threading
import time
import uuid
from typing import Any, Callable, Optional


_FINGERPRINT_HEX_LENGTH = 32  # 128 bits after truncation


class RotationInGraceError(RuntimeError):
    """Raised when a second rotation is requested before grace expires."""


def _canonical_bytes(value: Any) -> bytes:
    return json.dumps(
        value,
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
        default=repr,
    ).encode("utf-8")


def _digest(key: bytes, canonical_value: bytes) -> str:
    return hmac.new(key, canonical_value, hashlib.sha256).hexdigest()[
        :_FINGERPRINT_HEX_LENGTH
    ]


class ProgressFingerprintKeyManager:
    """Own the current HMAC key and, during grace, exactly one prior key."""

    def __init__(
        self,
        grace_seconds: float = 60,
        *,
        clock_ns: Callable[[], int] = time.monotonic_ns,
        key_factory: Callable[[int], bytes] = secrets.token_bytes,
        version_factory: Callable[[], object] = uuid.uuid4,
        timer_factory: Callable[..., object] = threading.Timer,
    ) -> None:
        if grace_seconds < 0:
            raise ValueError("grace_seconds must be non-negative")
        self.grace_seconds = grace_seconds
        self._grace_ns = int(grace_seconds * 1_000_000_000)
        self._clock_ns = clock_ns
        self._key_factory = key_factory
        self._version_factory = version_factory
        self._timer_factory = timer_factory
        self._lock = threading.RLock()
        self._current_version = str(self._version_factory())
        self._current_key = self._key_factory(32)
        self._previous_version: Optional[str] = None
        self._previous_key: Optional[bytes] = None
        self._deadline_ns: Optional[int] = None
        self._expiry_timer: Optional[object] = None

    @property
    def current_version(self) -> str:
        with self._lock:
            return self._current_version

    @property
    def has_previous_key(self) -> bool:
        with self._lock:
            self._retire_expired_locked(self._clock_ns())
            return self._previous_key is not None

    def _clear_previous_locked(self) -> None:
        self._previous_version = None
        self._previous_key = None
        self._deadline_ns = None
        self._expiry_timer = None

    def _retire_expired_locked(self, now_ns: int) -> None:
        if self._deadline_ns is not None and now_ns >= self._deadline_ns:
            self._clear_previous_locked()

    def _expire_if_expected(self, expected_version: str, expected_deadline: int) -> None:
        with self._lock:
            if (
                self._previous_version != expected_version
                or self._deadline_ns != expected_deadline
            ):
                return
            if self._clock_ns() >= expected_deadline:
                self._clear_previous_locked()

    def rotate_redaction_key(self) -> str:
        """Install a fresh key/version and retain one prior key during grace."""
        with self._lock:
            now_ns = self._clock_ns()
            self._retire_expired_locked(now_ns)
            if self._previous_key is not None:
                raise RotationInGraceError(
                    "redaction-key rotation is already inside its grace period"
                )

            previous_version = self._current_version
            previous_key = self._current_key
            current_version = str(self._version_factory())
            current_key = self._key_factory(32)
            deadline_ns = now_ns + self._grace_ns

            self._previous_version = previous_version
            self._previous_key = previous_key
            self._current_version = current_version
            self._current_key = current_key
            self._deadline_ns = deadline_ns

            timer = self._timer_factory(
                self.grace_seconds,
                self._expire_if_expected,
                args=(previous_version, deadline_ns),
            )
            self._expiry_timer = timer
            if hasattr(timer, "daemon"):
                timer.daemon = True
            timer.start()
            return current_version

    def compute_progress_fingerprints(
        self, value: Any
    ) -> tuple[tuple[str, str], ...]:
        """Return current-first versioned digests from one canonical byte string."""
        if value is None:
            return ()
        with self._lock:
            canonical_value = _canonical_bytes(value)
            now_ns = self._clock_ns()
            self._retire_expired_locked(now_ns)
            pairs = [
                (self._current_version, _digest(self._current_key, canonical_value))
            ]
            if self._previous_key is not None and self._previous_version is not None:
                pairs.append(
                    (
                        self._previous_version,
                        _digest(self._previous_key, canonical_value),
                    )
                )
            return tuple(pairs)


_KEY_MANAGER = ProgressFingerprintKeyManager()


def get_progress_fingerprint_key_manager() -> ProgressFingerprintKeyManager:
    return _KEY_MANAGER


def rotate_redaction_key() -> str:
    """Rotate the process-local key and return only its public version label."""
    return _KEY_MANAGER.rotate_redaction_key()


def compute_progress_fingerprints(value: Any) -> tuple[tuple[str, str], ...]:
    return _KEY_MANAGER.compute_progress_fingerprints(value)


def compute_progress_fingerprint(value: Any) -> Optional[str]:
    """Compatibility helper returning only the current digest."""
    pairs = compute_progress_fingerprints(value)
    return pairs[0][1] if pairs else None
