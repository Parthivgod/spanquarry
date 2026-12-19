import asyncio

from worker.harness import inject


def test_cycle_harness_emits_actual_a_b_a(monkeypatch):
    sent = []

    class Client:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            pass

        async def post(self, url, json, headers):
            sent.append(json)
            class Response:
                def raise_for_status(self):
                    pass
            return Response()

    monkeypatch.setattr(inject.httpx, "AsyncClient", Client)
    asyncio.run(inject.inject_delegation_cycle())
    assert [span["agent_id"] for span in sent] == ["agent-A", "agent-B", "agent-A"]
    assert [span["parent_span_id"] for span in sent] == [None, "delegation-1", "delegation-2"]
