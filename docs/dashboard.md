# SpanQuarry Dashboard Guide

Live execution-graph visualization and historical replay for SpanQuarry.

## Running

```powershell
cd dashboard
npm install
npm run dev        # http://localhost:5173
```

The dev server proxies `/ingest`, `/traces`, `/history`, `/stats`, and `/ws` to the Nginx front door (`http://localhost:80` / `wss`-capable `:8443`), so the dashboard exercises the same path a deployed dashboard uses. The local stack (`infra/`) must be running for persisted data; a labeled bundled replay remains available when it is offline.

## Using the dashboard

- **Replay mode** (default): `GET /traces` supplies timestamps and lifecycle status so the most recent completed trace can load immediately. If history is unavailable or empty, the dashboard uses a clearly labeled bundled support-triage trace. Manually choosing a trace pins it, preventing background live traffic from interrupting the investigation.
- **Live mode**: `/ws` connects silently in the background. A connection alone does not change modes; the first new span/anomaly activates Live from an automatic replay. One trace is shown at a time, with a selector when several traces are active. A disconnect preserves the canvas for an eight-second reconnect window, and a trace whose latest span states are all ended settles to Replay after three inactive seconds.
- **Simulated mode**: **Run Simulated Demo** replays canonical support-triage span lifecycle events at 800 ms intervals, including one token-spike anomaly. Restart and Stop are local controls. The completed simulation remains clearly labeled until Exit is selected and never calls `/ingest`, an LLM, or another external API.
- **Universal graph path**: replay snapshots, live frames, and simulation frames normalize into the same reducer-owned trace buckets and render through `TraceGraph` with the existing React Flow + dagre canvas and InspectPanel.
- **Metrics**: Current Trace retains node-state counts. All Time reads distinct trace count, distinct traces with anomalies, and backend process uptime from `GET /stats`; the labeled fallback describes only the bundled fixture rather than production history.
- **Redaction indicator**: a 🔒 Redacted Data badge appears in the header whenever any visible span carries `[REDACTED]` payloads (SDK-side redaction was enabled).

## Accessibility

Verified with axe-core (0 violations) and Lighthouse (accessibility 100) — see CHANGELOG 2026-08-21 00:20 / 2026-08-22 01:40. Design rules to preserve when contributing:

- Node states must carry non-hue cues (status glyphs, dashed anomalous border) — never color alone; error-red vs. complete-green is indistinguishable under red-green color-vision deficiency.
- Every interactive element must be keyboard reachable (graph nodes are `role="button"` with `tabIndex=0`; Enter opens the InspectPanel).
- Text must meet ≥4.5:1 contrast on the dark theme (stat labels, node meta text).

## Repeatable checks

```powershell
node scripts/a11y-scan.mjs          # axe-core scan + Tab-order probe
node scripts/keyboard-nav-test.mjs  # Enter opens InspectPanel from keyboard
node scripts/escape-close-test.mjs  # Escape closes InspectPanel
npm run test:state-machine          # replay/live/pinned/simulation/fallback transitions
npx lighthouse http://localhost:5173 --chrome-flags="--headless=new"  # scores
```

## Known notes

- A fresh WebSocket starts at the current Redis stream tail; retained cursors cover reconnect gaps while the referenced stream entries still exist.
- Lighthouse performance scores on the dev server are not representative of a production build.
