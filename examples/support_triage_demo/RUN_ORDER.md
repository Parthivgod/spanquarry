# RUN_ORDER — scripted demo sequence

Run with the dashboard open in Live mode (http://localhost:5173) and the
local stack up. Each command from `examples/support_triage_demo/` with
AWS credentials + `AWS_REGION` exported (real Bedrock LLM calls — setup in the root README, §3.3). Wait for each run to finish before starting the next so the
audience can watch each graph build live.

Before spending on a ticket, check authentication in the **same PowerShell
session**. These are the documented local defaults; a custom backend key must
match instead. `AGENTSCOPE_API_KEY` is no longer read by the renamed SDK.

```powershell
$env:SPANQUARRY_API_KEY = "test-key"
$env:SPANQUARRY_INGEST_URL = "http://localhost:8000/ingest"
python main.py --check-ingest
```

This sends an invalid empty span solely to check authentication: expected HTTP
422 means auth passed, and no span is stored. HTTP 401 means a missing/wrong key.
Normal ticket runs perform the same startup check before importing the Bedrock
client. SDK delivery remains fail-silent if the backend fails later.

## 1. Establish normalcy — two happy-path tickets

```powershell
python main.py HAPPY-BILLING-001
python main.py HAPPY-TECH-002
```

**Say:** "Real LLM classifies the ticket, the right specialist investigates
with its tool, the composer drafts the reply. Note the hierarchy — router,
specialist with its tool calls, composer — and that nothing is flagged.
Observability attached with two lines; the agent code never imported
SpanQuarry." *(Zero false positives is part of the credibility.)*

## 2. Delegation cycle — strongest visual opener

```powershell
python main.py DELEGATION-CYCLE-001
```

**Say:** "The ticket is genuinely ambiguous — billed for a feature that
crashes. Billing correctly says 'not billing', Technical correctly says 'not
technical', and routing bounces back to a previously visited agent —
SpanQuarry flags the cycle the moment the revisit happens." *(Watch the
nested Billing → Technical → Billing structure and the ⚠ badge appear
live.)*

## 3. Failure loop

```powershell
python main.py FAIL-LOOP-002
```

**Say:** "The account store keeps returning an ambiguous record, the agent
does the reasonable thing and retries — four identical calls inside sixty
seconds and SpanQuarry flags the loop." *(Click the account node → inspect
the retries in the span detail.)*

## 4. Token spike

```powershell
python main.py TOKEN-SPIKE-004
```

**Say:** "This customer attached their entire interaction history. The
composer's single LLM call crosses the eight-thousand-token threshold — a
cost and context-hygiene problem surfacing live." *(Inspect the composer
node's token usage.)*

## 5. Timeout — closer (takes ~35s, so run it last)

```powershell
python main.py TIMEOUT-003
```

**Say:** "The diagnostic tool hangs past thirty seconds for this workspace —
the node stays incomplete while the tool runs; the completed span triggers
the timeout alert. There is no periodic timeout ticker. SpanQuarry surfaced
all four; it never touched the agent —
detection, not enforcement."

## Optional encore

```powershell
python main.py happy   # remaining happy-path tickets — system still normal
```
