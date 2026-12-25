from unittest.mock import AsyncMock

from agenta.sdk.contexts.tracing import TracingContext
from agenta.sdk.middlewares.routing import auth
from fastapi.testclient import TestClient
from opentelemetry.trace import get_current_span


def test_root_invoke_passes_inbound_trace_context_to_workflow(monkeypatch):
    from entrypoints import main

    trace_id = "0123456789abcdef0123456789abcdef"
    span_id = "0123456789abcdef"
    session_id = "sess-example"
    seen = []

    async def invoke(*, request, credentials):
        tracing = TracingContext.get()
        parent = (
            get_current_span(tracing.traceparent).get_span_context()
            if tracing.traceparent is not None
            else None
        )
        seen.append((tracing.baggage, parent, request.session_id))
        return "ok"

    monkeypatch.setattr(auth, "get_credentials", AsyncMock(return_value=None))
    monkeypatch.setattr(main, "invoke_workflow", invoke)

    with TestClient(main.app) as client:
        response = client.post(
            "/services/invoke",
            json={},
            headers={
                "Authorization": "Secret test-token",
                "traceparent": f"00-{trace_id}-{span_id}-01",
                "baggage": f"ag.meta.user=qa1,ag.session.id={session_id}",
            },
        )
        assert response.status_code == 200
        assert (
            client.post(
                "/services/invoke",
                json={},
                headers={"Authorization": "Secret test-token"},
            ).status_code
            == 200
        )

    baggage, parent, resolved_session_id = seen[0]
    assert baggage == {"ag.meta.user": "qa1", "ag.session.id": session_id}
    assert parent is not None
    assert parent.trace_id == int(trace_id, 16)
    assert parent.span_id == int(span_id, 16)
    assert resolved_session_id == session_id
    next_baggage, next_parent, next_session_id = seen[1]
    assert next_baggage is None
    assert next_parent is None or not next_parent.is_valid
    assert next_session_id is None
