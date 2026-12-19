# SpanQuarry

SpanQuarry shows what Python agents did, where they failed, and how a run unfolded. The SDK instruments LangGraph callbacks and custom Python functions. FastAPI stores spans in Redis, an independent worker flags six classes of anomalies, and the dashboard shows live traces and replays.

## Run locally

Use Docker Desktop in Linux container mode, or Docker Engine 28 or newer with Docker Compose. Port `8080` must be free. The dashboard and its APIs share `http://127.0.0.1:8080`. [Docker port binding](https://docs.docker.com/engine/network/port-publishing/)

### Pull v0.1.0

1. Download [compose.yaml](https://github.com/Parthivgod/spanquarry/releases/download/v0.1.0/compose.yaml) into an empty folder.
2. In that folder, create a `.env` file with this line. Replace the example value with your own local key.

   ```dotenv
   SPANQUARRY_API_KEY=replace-with-your-local-secret
   ```

3. Open a terminal in that folder and run these commands.

   ```sh
   docker compose pull
   docker compose up --no-build --wait
   ```

4. Open [the dashboard](http://127.0.0.1:8080) and click **Run Simulated Demo**.

The public images target `linux/amd64`. Docker downloads them without a GitHub login. Docker and the downloaded Compose file are all you need for the dashboard and demo.

### Build from source

```sh
git clone https://github.com/Parthivgod/spanquarry.git
cd spanquarry
```

Create a `.env` file next to `compose.yaml`. Replace the example key with a unique local secret.

```dotenv
SPANQUARRY_API_KEY=replace-with-your-local-secret
SPANQUARRY_VERSION=local
```

```sh
docker compose -f compose.yaml -f compose.build.yaml build
docker compose up --no-build --wait
```

## See a trace

Open [the dashboard](http://127.0.0.1:8080) and select **Run Simulated Demo** to see recorded spans. To send a real trace using the SDK already in the backend image, run this from the Compose directory.

```sh
docker compose exec -T backend python -c "
import asyncio
from spanquarry.sender import sender
from spanquarry.trace import trace

async def main():
    trace('quickstart')(lambda: 'hello')()
    await asyncio.wait_for(sender.queue.join(), timeout=5)

asyncio.run(main())
"
curl http://127.0.0.1:8080/traces
```

Select the trace in **Live** or **Historical Replay** to inspect its spans. On Windows PowerShell, use `curl.exe` if `curl` resolves to an alias.

## Instrument an agent

From the source checkout, install the SDK into your application's Python environment.

```sh
python -m pip install -e ./sdk
```

Set these environment variables **before** importing `spanquarry`. Use the key from the Compose `.env` and the port you selected. SDK redaction is optional and removes inputs and outputs before sending spans. Full payload capture is the default.

| Variable | Value |
| --- | --- |
| `SPANQUARRY_API_KEY` | The stack's ingestion key |
| `SPANQUARRY_INGEST_URL` | `http://127.0.0.1:8080/ingest` |
| `SPANQUARRY_REDACT_ENABLED` | `true` for client-side payload redaction |

Use the `trace` decorator on custom functions. Call them from your agent's running asyncio loop so the SDK can deliver telemetry. For OpenAI calls, use `patch` from `spanquarry.patch`.

```python
from spanquarry.trace import trace

@trace("lookup")
def lookup(query: str) -> str:
    return f"Result for {query}"
```

For LangGraph, install `./sdk[langgraph]` and pass a callback to the compiled graph.

```python
from spanquarry import LangGraphAdapter

adapter = LangGraphAdapter(agent_id="my-agent", trace_id="my-run-1")
result = await graph.ainvoke(state, config={"callbacks": [adapter]})
```

For a complete offline example, install `examples/langgraph_demo_agent/requirements.txt` and run `python examples/langgraph_demo_agent/main.py` with the SDK environment above. The [support-triage example](examples/support_triage_demo/RUN_ORDER.md) uses AWS Bedrock. Run `python main.py --check-ingest` from that example directory to verify ingestion credentials before making model calls.

## Configure and operate

- Set `SPANQUARRY_PORT` in `.env` if port `8080` is occupied. Update the agent endpoint to match.
- Set any supported `SPANQUARRY_ANOMALY_*` variable in `.env` to override a worker threshold. Defaults and variable names are in [infra/.env.example](infra/.env.example). The worker flags crashes, failure loops, timeouts, token spikes, call storms, and delegation cycles.
- Run `docker compose ps` for service status and `docker compose logs --tail=100 backend worker dashboard` for recent logs.
- Run `docker compose down` to stop the stack and keep the Redis volume. `docker compose down --volumes` permanently clears stored traces.
- To update, use the new release's Compose file in the same directory, remove any old `SPANQUARRY_VERSION` override, then repeat the pull and start commands. Keep a backup of the Redis volume before switching versions.

The dashboard binds only to IPv4 loopback. Redis and the backend have no published ports. The ingestion key protects `POST /ingest`. Read endpoints `/traces`, `/history/{trace_id}`, `/stats`, and WebSocket `/ws` are accessible to local clients. Keep this stack on a trusted machine. Redis retains traces across restarts and can grow with use.

If ingestion returns `401`, compare the SDK key with the stack's `SPANQUARRY_API_KEY` and check the ingest URL. If the dashboard has no live trace, send a new event while **Live** is open or select a stored trace in **Replay**.

## Report an issue or contribute

Search [open issues](https://github.com/Parthivgod/spanquarry/issues), then [open an issue](https://github.com/Parthivgod/spanquarry/issues/new) with the image tag or commit, OS and CPU architecture, `docker compose version`, reproduction steps, expected and actual behavior, and relevant sanitized logs. Remove secrets and trace payloads before posting. For feature requests, describe the workflow and desired outcome.

For a pull request, read [RULES.md](RULES.md) and [INSTRUCTIONS.md](INSTRUCTIONS.md). Use a focused branch and describe what changed and how you verified it. Run `git config merge.union.driver true` once in the clone for the append-only project logs.

Use Python 3.11 and Node.js 24. Start a disposable Redis instance on port `6379` for the worker tests. Those tests clear Redis DB 15.

```sh
docker run --rm --detach --name spanquarry-test-redis -p 127.0.0.1:6379:6379 redis:7
python -m pip install -e "./sdk[langgraph,dev]"
python -m pip install -r backend/requirements.txt -r worker/requirements.txt
python -m pytest sdk/tests -q
python -m pytest worker/tests -q
docker stop spanquarry-test-redis
npm --prefix dashboard ci
npm --prefix dashboard run lint
npm --prefix dashboard run build
```

The [CI workflow](.github/workflows/ci.yml) also runs Redis-backed backend tests and the demo regressions. See the [architecture and evaluation overview](PROJECT_OVERVIEW.md) for project design and measured results.

## Publish a container release

1. Review the exact source commit and pass CI before tagging it. Set the matching default tag in `compose.yaml` for each release. Create and push a fresh tag such as `v0.1.0`.
2. The [container workflow](.github/workflows/containers.yml) builds the backend, worker, and dashboard, tests them together with Redis, then pushes the tested images to `ghcr.io/parthivgod/spanquarry-{backend,worker,dashboard}:<tag>`. The workflow uses the repository's `GITHUB_TOKEN`.
3. On the first publication, set all three packages to **Public** in GitHub Package settings. Verify that `docker compose pull` and `docker compose up --no-build --wait` work in a clean Docker environment without GHCR credentials. [GitHub Container Registry documentation](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry)
4. Publish the GitHub Release with the matching `compose.yaml` attached. Each new tag gets its own image versions.

## License

[MIT](LICENSE)
