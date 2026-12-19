## Future Work

Any idea that's plausible but out of current scope (RULES.md §1), or that's in-scope but deferred goes here instead of into the codebase.

<!-- Example format:
## <short title>
- **Proposed by:** <session/date>
- **Why it's deferred:** <out of scope per RULES.md §1 / deferred per Build Plan §X / etc.>
- **What it would take:** <brief note, optional>
-->

## Bounded SDK Outage Buffer and Loss Signal
- **Proposed by:** Privacy and reliability evaluation / 2026-09-07
- **Why it's deferred:** The shipped `AsyncEventSender` uses an unbounded `asyncio.Queue`. The 2026-09-07 sustained Redis-outage study evaluates a bounded design, but the user explicitly scoped that implementation to the evaluation artifact rather than production behavior.
- **What it would take:** Add a 10,000-event or 10 MiB cap, whichever is reached first; evict the oldest queued event; expose a monotonic dropped-event counter; specify shutdown/recovery behavior; and add SDK tests proving host calls remain nonblocking while memory remains bounded.

## Durable HMAC Lifecycle and Cross-Restart Equality
- **Proposed by:** Privacy and reliability evaluation / 2026-09-07; scope corrected after paper integration / 2026-09-18
- **Current implementation:** Versioned fingerprints and exactly one previous key during a 60-second grace period are shipped. Keys remain process-local; a second rotation inside grace is rejected. This is not pending implementation.
- **Why the remainder is deferred:** Durable secret storage, cross-restart comparison, automatic rotation policy and chained rotations are outside the approved one-key grace design.
- **What it would take:** A separately reviewed privacy/key-lifecycle design, secure storage and retirement policy, explicit equality-linkage limits, and cross-restart/chained-rotation tests before changing those boundaries.

## Per-Tenant HMAC Key Scope
- **Proposed by:** Privacy and reliability evaluation / 2026-09-07
- **Why it's deferred:** Tenant identity and multi-tenant access control are out of scope under RULES.md §1. The current SDK has one process-local HMAC key, so it cannot claim tenant isolation.
- **What it would take:** Establish an authenticated tenant identity before hashing, define tenant-key storage/rotation and deletion semantics, prevent cross-tenant key selection, add schema/version handling, and repeat isolation tests under a production key-management implementation.

## Monitored-Agent Termination Affordance
- **Proposed by:** Dashboard UI redesign / 2026-08-23
- **Why it's deferred:** Out of scope under RULES.md §1 and §3 invariant #7. SpanQuarry detects and explains anomalies; it must not terminate or otherwise remediate the monitored agent automatically or through a dashboard control.
- **What it would take:** An explicit product-scope and safety-policy change, plus a trustworthy process identity/control contract (the current span schema has no PID or equivalent termination target). Until then, the reference image's “Terminate Agent” control is intentionally omitted.

## Causal Incident Grouping
- **Proposed by:** Delegation-aware adapter review / 2026-08-27
- **Why it's deferred:** Deliberately excluded from the delegation-context and privacy-preserving loop-detection cycle. The review scored it Medium-High effort and not fully novel because causal graph reconstruction and root-cause ranking overlap existing AgentTrace functionality.
- **What it would take:** A separately approved design for grouping causally related flags from the existing six rules, distinguishing initiating signals from downstream symptoms, defining evaluation ground truth, and updating the dashboard without introducing a new anomaly category or enforcement behavior.

## Reconnect Retention and Invalid-Cursor Policy
- **Proposed by:** Production convergence evaluation / 2026-09-03
- **Why it's deferred:** The current cursor catch-up is verified only while referenced Redis stream entries remain retained. The project has no approved long-disconnection retention contract.
- **What it would take:** Define stream-trimming and cursor-expiry semantics, expose a detectable resynchronization response, force an authoritative history snapshot when a cursor is invalid, and test multi-hour disconnections plus Redis restoration.

## Container-Isolated Comparison Telemetry
- **Proposed by:** Replicated three-way comparison / 2026-09-03
- **Why it's deferred:** Current process CPU/RSS excludes product server containers, and host network counters can include unrelated traffic.
- **What it would take:** Pin identical resource limits, record per-container CPU/RSS/network/storage for SpanQuarry, Langfuse, and Phoenix, and repeat with enough independent hosts or processes for useful uncertainty estimates.
