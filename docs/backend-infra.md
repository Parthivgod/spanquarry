# SpanQuarry Backend & Infrastructure Guide

Backend (FastAPI), anomaly worker, and the local docker-compose deployment. Audience: contributors working on Track B components and anyone deploying the local stack.

**Implementation checked:** 2026-09-18 against local `main` at `371f48e`.
The paper branch's versioned HMAC privacy/key-rotation implementation and the
worker corrections are integrated. This describes repository behavior; it does
not establish which image is running in an existing developer or production stack.

## Architecture

```
SDK (monitored agent) ──HTTPS/HTTP──▶ Nginx (:80 plain / :8443 TLS)
                                        │  /ingest  /history  /traces  /ws
                                        ▼
                                    Backend (FastAPI, uvicorn, 4 workers)
                                        │
                                        ▼
                              Redis Streams (agentscope:events)
                                │                    │
                                │ XREAD              │ XREAD
                                ▼                    ▼
                          Anomaly Worker       WS relay (/ws) ──▶ Dashboard
                                │
                                ▼
                      Redis Stream (agentscope:anomalies) ──▶ WS relay ──▶ Dashboard
```

Key invariants (RULES.md §3): the worker is independently killable — ingestion never depends on it (#6); events are processed in strict arrival order (#4); the schema lives only in `sdk/spanquarry/schema.py` (#2, Decision 2).

## Components

- `backend/app/ingest.py` — `POST /ingest` (API-key auth, FR-7); one Lua operation appends to `agentscope:events`, registers the trace, records the Redis message ID, and stores the ordered per-trace payload copy.
- `backend/app/history.py` — `GET /history/{trace_id}` snapshots a complete payload index with one transactional `LLEN`/`LRANGE`. Legacy or partially indexed traces use authoritative Redis message-ID ordering. `GET /traces` returns the most-recent-first trace list.
- `backend/app/ws.py` — `GET /ws` WebSocket relay multiplexing the events and anomalies streams; optional event/anomaly cursors provide retained-stream reconnect catch-up.
- `backend/app/redis_client.py` — shared async Redis clients with one-second health checks and bounded exponential reconnect retries.
- `worker/main.py` — independent process; XREADs `agentscope:events`, evaluates the six rule-based detectors (`worker/rules/`), writes anomalies to `agentscope:anomalies`; resumes from `agentscope:worker:last_id`. Retained events can be caught up after restart, but detector history is in memory and is not reconstructed; caught validation/evaluation/persistence failures can still advance the checkpoint.
- `infra/docker-compose.yml` — redis (AOF persistence), backend (4 workers), worker, nginx.
- `infra/nginx/nginx.conf` — reverse proxy; terminates TLS on :8443.

## Anomaly worker: current rules and privacy contract

The worker observes events and stores findings; it never remediates the monitored
agent. All six rules consume the shared `Span` model. Defaults below come from
`worker/config.py` and rule implementations; they are not field-optimal claims.

| Rule | Current default trigger |
|---|---|
| Failure loops | At least four distinct LLM/tool call IDs with the same operation and comparison evidence, within 60 seconds, isolated by `(trace_id, agent_id)` |
| Crashes | Execution error, explicit `tool_status="error"` on a tool call, or a completed LLM call with empty output |
| Timeouts | Duration strictly greater than 30 seconds; incomplete spans are checked only when an event arrives, with no periodic ticker |
| Token spikes | More than 8,000 tokens on one call, or more than 20,000 cumulative trace tokens within the fixed 60-second window |
| Message storms | More than 20 distinct LLM/tool call span IDs within five seconds; first possible flag at call 21. Historical all-span findings are shown as framework activity bursts. |
| Delegation cycles | The current agent reappears in its available parent-span ancestry |

Loop/storm windows use producer `start_time`; cumulative tokens use `end_time or
start_time`. Events stay in Redis arrival order. Late timestamps can affect
pruning; there is no watermark. Loop records retain the first observation per
call ID; token/storm records keep the latest arrival per ID. Single-call token
exceedances return before adding that call to cumulative history. Numeric
overrides use the seven validated `SPANQUARRY_ANOMALY_*` variables in
`worker/config.py`, loaded when the engine starts.

### Client-side HMAC privacy

Redaction is **opt-in**, enabled on the monitored SDK client with
`SPANQUARRY_REDACT_ENABLED=true` or `set_redaction_enabled(True)`. Full capture
remains the default. In redacted mode, `sdk/spanquarry/sender.py` prepares a deep
wire copy before enqueue, replaces `input` and `output` with `[REDACTED]`, and
computes input comparison evidence before discarding those fields from that copy.
It does not change the host application's original span.

`sdk/spanquarry/privacy.py` canonicalizes input as sorted-key compact UTF-8 JSON
(`default=repr` for other objects), then computes HMAC-SHA256 using a randomly
generated 32-byte process-local secret. The transmitted digest is truncated to
128 bits (32 lowercase hex characters). Keys remain in SDK process memory and
are not serialized or transmitted to the backend, worker, Redis or dashboard.
This provides exact equality evidence, not encryption or semantic similarity.
Equal inputs under a shared key intentionally remain linkable; changed canonical
input can evade exact-match detection even when its meaning is similar.

The canonical schema sends `progress_fingerprints`: at most two distinct UUID
`key_version` labels paired with digests, current first. The scalar
`progress_fingerprint` is retained for compatibility. `None` input produces an
explicit empty versioned list, meaning comparison evidence is unavailable.

This scrubs **only input/output**. Names, identities, timings, token usage,
delegation context and `status.exception_details` remain available; exception
strings can contain sensitive content. Do not describe the entire event as
anonymized or claim that HMAC eliminates all inference or live-memory risk.

### Explicit rotation with one previous key

Call this in the monitored Python process, rather than the backend/worker:

```python
from spanquarry.config import set_redaction_enabled
from spanquarry.privacy import rotate_redaction_key

set_redaction_enabled(True)
new_public_version = rotate_redaction_key()  # Returns a UUID label, never the key.
```

Each rotation generates a fresh independent secret and public UUID. The default
manager retains **exactly one previous key for 60 seconds**, measured by a
monotonic clock. New calls inside grace carry both current and previous digests,
allowing a four-call episode spanning one rotation to match a common pair.
Calling rotation again during grace raises `RotationInGraceError`; the application
must schedule explicit calls accordingly. There is no automatic rotation schedule.

At expiry, a timer drops the previous-key reference; fingerprint and rotation
operations also check the deadline, so a delayed timer cannot extend old-key use.
Dropping Python references does not guarantee physical memory erasure. Retirement
also does not delete fingerprints already queued or persisted.

The sender freezes the first-emission fingerprint snapshot per `span_id` across
active/completed lifecycle events. Retries reuse the prepared payload, so queue
delay, rotation or grace expiry cannot relabel an already-prepared event.

### How Failure Loops matches rotated fingerprints

The worker prefers the versioned list whenever it is not `None`. It compares
exact `(key_version, digest)` pairs for the same operation within the same
trace/agent scope. It counts distinct call IDs for each pair separately and uses
the largest matching count; it never adds counts across keys. Findings retain
the chosen public version/digest, count and contributing call IDs. Lifecycle
updates/replays do not replace or recount a retained loop observation.

An explicit empty versioned list never falls back to the shared `[REDACTED]`
literal. Scalar-only historical events use a separate legacy comparison path
(scalar fingerprint when present, otherwise input/name signature); they do not
match versioned events. Upgrade the worker before enabling rotation in updated
SDK clients: older workers cannot preserve the rotation-spanning comparison.

Supported continuity is limited to calls sharing a version inside the detector
window. Newly prepared calls after grace no longer include the retired key.
Cross-process/cross-SDK-restart equality, durable key storage, per-tenant key
isolation and chained rotations during grace are not supported. A worker restart
also loses its in-memory pattern history. These limits are independent of durable
event retention and anomaly-write deduplication.

### Stored findings and verification

Findings include UTC worker-detection time, contributing span IDs, rule version
and active threshold snapshot. Persisted replay identity is SHA-256 of
`rule:span_id:trace_id` in a per-trace Redis SET, with Lua stream/list append; this
is separate from the SDK's HMAC privacy mechanism. It excludes rule version and
thresholds and does not promise rollback on unexpected Redis script errors.
Redis strings intentionally remain `agentscope:*` under the permanent RULES.md
exception, despite SpanQuarry package/import/environment names.

Checked on 2026-09-18 using imports from this checkout: **14 focused tests
passed**, covering key/grace boundaries, rejected in-grace rotation, lifecycle
snapshot freezing, JSON round-trip rotation-spanning loops, unavailable evidence,
schema/version validation, same/changed private input, actual HTTP wire redaction
and contributor metadata. No new performance or field-accuracy experiment ran.

```powershell
python -m pytest sdk/tests/test_key_rotation.py sdk/tests/test_privacy_fingerprint.py sdk/tests/test_redaction_wire.py worker/tests/test_failure_loops.py -q
```

See [dated worker evidence](../worker/verification/README.md), the
[implemented rotation specification](../manuscript/paper-simplification-v2/key-rotation-spec.md),
[retained rotation retest](../manuscript/paper-simplification-v2/results/key_rotation_retest.md),
and [deployment-readiness gates](deployment-readiness.md). Older evaluation packages
describe their recorded historical implementations; their results are not rewritten
to imply the current implementation was tested at an earlier date.

## Running the stack

```powershell
cd infra
$env:SPANQUARRY_API_KEY = "<your-key>"
docker compose up --build -d
docker compose ps   # redis, backend, worker, nginx all Up
```

TLS (local, self-signed — generate once; certs are gitignored):

```powershell
openssl req -x509 -nodes -newkey rsa:2048 -days 365    -keyout nginx/certs/server.key -out nginx/certs/server.crt    -subj "//CN=localhost" -addext "subjectAltName=DNS:localhost,IP:127.0.0.1"
```

Endpoints: `http://localhost/{ingest,traces,history,ws}` and the same over `https://localhost:8443` (self-signed).

## Testing & operational checks

- Unit/integration: `cd backend; python -m pytest tests` (18 tests; uses a local Redis on `localhost:6379` — point `REDIS_URL` elsewhere to avoid touching a running stack's data).
- End-to-end smoke: `python scripts/smoke-test.py` (requires an externally managed Redis and free port 8000, uses isolated DB 14, and starts its own backend and worker; do not run it over an already running full stack).
- Load testing: `infra/loadtest/` — `locustfile.py` (mixed traffic), `locustfile_ingest_only.py`, and `event_latency_probe.py` (event-to-dashboard latency; run alongside background load).
- Resilience: `scripts/resilience-stack.py {worker-kill|redis-restart|slow-ws}`.
- Backend-kill from the SDK side: `scripts/resilience-backend-kill.py` (Track A).

## Known operational notes

- `/traces` may briefly list a trace whose events were externally flushed (the read index outlives the stream); `/history` falls back and 404s correctly. Logged in `docs/future-work.md`.
- Redis requests use bounded reconnect retries and stale pooled connections are health-checked. The latest ready-state restart run retained 40/40 bounded test events and recovered in about one second with no post-restart transient failures; calls made while Redis itself is unavailable may still fail, and non-idempotent retry ambiguity is not claimed away.
- The ordered payload copy improves history latency at the cost of additional Redis memory. Complete new traces use it; legacy/partial traces remain on the message-ID fallback to prevent truncation.
