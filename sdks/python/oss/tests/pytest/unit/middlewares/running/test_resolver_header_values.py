"""A masked header value in a run becomes the stored value or the run is refused.

The API returns header values masked. For a caller who may edit, a mask of an inline
configuration becomes the value stored at the same place and address. Any other mask is
refused, so a mask is never sent as a header value. The inspect answer and the trace record configuration masked.
"""

import base64
import json
from types import SimpleNamespace
from traceback import format_exception
from unittest.mock import AsyncMock, Mock

import pytest
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import (
    InMemorySpanExporter,
)

import agenta as ag
from agenta.sdk.agents.handler import make_agent_handler
from agenta.sdk.agents.mcp import MCPConfigurationError
from agenta.sdk.contexts.routing import RoutingContext, routing_context_manager
from agenta.sdk.contexts.running import RunningContext, running_context_manager
from agenta.sdk.decorators.tracing import _with_masked_configuration, instrument
from agenta.sdk.engines.running.errors import InvalidConfigurationParameterV0Error
from agenta.sdk.engines.tracing.tracing import Tracing
from agenta.sdk.middlewares.running import normalizer, resolver
from agenta.sdk.models.workflows import (
    WorkflowInvokeRequest,
    WorkflowRequestData,
    WorkflowRevisionData,
)
from agenta.sdk.utils.header_masking import mask_header_values

MCP_URL = "https://mcp.example.com/mcp"


def _parameters(key):
    return {
        "agent": {
            "mcps": [
                {
                    "name": "search",
                    "connection": {
                        "type": "http",
                        "url": MCP_URL,
                        "headers": {"X-Api-Key": key},
                    },
                }
            ]
        }
    }


def _masked():
    return mask_header_values({"data": {"parameters": _parameters("stored-key")}})[
        "data"
    ]["parameters"]


def _request(parameters=None, revision=None):
    return SimpleNamespace(
        data=SimpleNamespace(parameters=parameters, revision=revision),
        references={"application_revision": {"id": "r"}},
    )


async def _prepare(request):
    await resolver._restore_inline_header_masks(
        request, registered_uri=None, credentials=None
    )


@pytest.mark.asyncio
async def test_masked_inline_parameters_are_refused():
    with pytest.raises(InvalidConfigurationParameterV0Error):
        await _prepare(_request(parameters=_masked()))


@pytest.mark.asyncio
async def test_masked_inline_revision_data_is_refused():
    revision = {"data": {"url": "https://hooks.example.com", "headers": {"A": "****"}}}
    with pytest.raises(InvalidConfigurationParameterV0Error):
        await _prepare(_request(revision=revision))


@pytest.mark.asyncio
async def test_masked_bare_revision_is_refused():
    revision = {"url": "https://hooks.example.com", "headers": {"A": "****"}}
    with pytest.raises(InvalidConfigurationParameterV0Error):
        await _prepare(_request(revision=revision))


@pytest.mark.asyncio
async def test_inline_values_without_a_mask_run_as_sent():
    request = _request(parameters=_parameters("typed-key"))
    await _prepare(request)
    assert request.data.parameters == _parameters("typed-key")


def _run_credential(**claims):
    payload = base64.urlsafe_b64encode(json.dumps(claims).encode()).decode()
    return f"Secret header.{payload.rstrip('=')}.signature"


@pytest.mark.asyncio
async def test_the_middleware_refuses_a_mask_before_it_resolves_anything(monkeypatch):
    log = Mock()
    resolve_revision = AsyncMock()
    monkeypatch.setattr(resolver, "log", log)
    monkeypatch.setattr(resolver, "resolve_revision", resolve_revision)
    call_next = AsyncMock()
    request = WorkflowInvokeRequest(data=WorkflowRequestData(parameters=_masked()))
    context = RunningContext(
        credentials=_run_credential(
            organization_id="org-1", project_id="project-1", user_id="user-1"
        )
    )

    with running_context_manager(context):
        with pytest.raises(InvalidConfigurationParameterV0Error):
            await resolver.ResolverMiddleware()(request, call_next)

    resolve_revision.assert_not_awaited()
    call_next.assert_not_awaited()
    fields = log.warning.call_args.kwargs
    assert fields["header"] == "'X-Api-Key'"
    assert fields["organization_id"] == "org-1"
    assert fields["project_id"] == "project-1"
    assert fields["user_id"] == "user-1"


@pytest.mark.asyncio
async def test_the_inspect_answer_masks_the_revision_it_read():
    from agenta.sdk.decorators.routing import handle_inspect_success

    request = WorkflowInvokeRequest(
        data=WorkflowRequestData(
            revision={
                "data": {
                    "url": "https://services.example.com/agent",
                    "parameters": _parameters("stored-key"),
                }
            },
            parameters=_parameters("stored-key"),
        )
    )

    response = await handle_inspect_success(request)

    assert "stored-key" not in response.body.decode()
    assert "****" in json.dumps(json.loads(response.body))


def test_the_trace_records_configuration_inputs_masked():
    inputs = {
        "parameters": _parameters("stored-key"),
        "inputs": {"headers": {"note": "kept as the caller sent it"}},
    }

    recorded = _with_masked_configuration(inputs)

    assert "stored-key" not in str(recorded["parameters"])
    assert recorded["inputs"] is inputs["inputs"]


# --- the stored value of an inline configuration --------------------------------------- #

AGENT_URI = "agenta:builtin:agent:v0"


def _stored(uri=AGENT_URI):
    return WorkflowRevisionData(uri=uri, parameters=_parameters("stored-key"))


async def _run(
    monkeypatch,
    parameters,
    *,
    allowed=True,
    stored=None,
    embeds=None,
):
    """The parameters the handler gets, and the mock that reads the stored revision."""
    read = AsyncMock(return_value=(stored, None, None))
    monkeypatch.setattr(resolver, "resolve_references_with_info", read)
    monkeypatch.setattr(resolver, "resolve_embeds", AsyncMock(return_value=embeds))
    monkeypatch.setattr(resolver.auth_module, "_AUTH_ENABLED", True)
    checker = AsyncMock(side_effect=lambda action, **_: allowed)
    ran = []

    async def _handler(request):
        ran.append(request.data.parameters)

    context = RunningContext(handler=_handler, revision={"data": {"uri": AGENT_URI}})
    with (
        routing_context_manager(RoutingContext(check_permission=checker)),
        running_context_manager(context),
    ):
        await resolver.ResolverMiddleware()(
            WorkflowInvokeRequest(
                references={"application_variant": {"slug": "v"}},
                data=WorkflowRequestData(parameters=parameters),
            ),
            _handler,
        )
    return ran[0], read


@pytest.mark.asyncio
async def test_a_mask_becomes_the_stored_value_for_an_editor(monkeypatch):
    changed = {**_masked(), "note": "unsaved"}

    ran, read = await _run(monkeypatch, changed, stored=_stored())

    assert ran == {**_parameters("stored-key"), "note": "unsaved"}
    # The stored revision is read as it is, without the values of its embeds.
    assert read.await_args.kwargs["request"].flags == {"resolve": False}


@pytest.mark.asyncio
async def test_a_mask_is_refused_without_the_edit_permission(monkeypatch):
    with pytest.raises(InvalidConfigurationParameterV0Error) as refusal:
        await _run(monkeypatch, _masked(), stored=_stored(), allowed=False)

    assert "stored-key" not in str(refusal.value)


@pytest.mark.asyncio
@pytest.mark.parametrize("stored", [None, _stored(uri="agenta:builtin:chat:v0")])
async def test_a_mask_is_refused_without_a_stored_agent(monkeypatch, stored):
    with pytest.raises(InvalidConfigurationParameterV0Error):
        await _run(monkeypatch, _masked(), stored=stored)


@pytest.mark.asyncio
async def test_typed_values_read_no_stored_revision(monkeypatch):
    ran, read = await _run(monkeypatch, _parameters("typed-key"), stored=_stored())

    assert ran == _parameters("typed-key")
    read.assert_not_awaited()


# --- the final configuration ------------------------------------------------------------ #


@pytest.mark.asyncio
async def test_a_mask_of_an_embed_is_refused(monkeypatch):
    embed = {"agent": {"mcps": [{"@ag.embed": {"@ag.references": {}}}]}}

    with pytest.raises(InvalidConfigurationParameterV0Error) as refusal:
        await _run(monkeypatch, embed, embeds=_masked())

    assert "X-Api-Key" in str(refusal.value)


@pytest.mark.asyncio
async def test_a_stored_revision_read_with_masks_is_refused(monkeypatch):
    read = WorkflowRevisionData(uri=AGENT_URI, parameters=_masked())

    with pytest.raises(InvalidConfigurationParameterV0Error):
        await _run(monkeypatch, None, stored=read)


# --- an entry the runtime cannot parse -------------------------------------------------- #

LONG_VALUE = "quartz-meadow-lantern-orchid-velvet"


@pytest.fixture
def spans(monkeypatch):
    """The spans an instrumented handler exports, in memory."""
    exporter = InMemorySpanExporter()
    tracing = Tracing(url="http://in-memory.invalid/otlp/v1/traces")
    tracing.redact = None
    tracing.redact_on_error = True
    tracing.tracer_provider = TracerProvider()
    tracing.tracer_provider.add_span_processor(SimpleSpanProcessor(exporter))
    tracing.tracer = tracing.tracer_provider.get_tracer("test")
    monkeypatch.setattr(ag, "tracing", tracing, raising=False)
    monkeypatch.setattr(ag, "tracer", tracing.tracer, raising=False)
    return exporter


def _shown_parts(text):
    """The parts of the stored value, six characters or longer, that a text shows."""
    parts = {LONG_VALUE[i : i + 6] for i in range(len(LONG_VALUE) - 5)}
    return sorted(part for part in parts if part in text)


@pytest.mark.asyncio
async def test_an_unreadable_entry_does_not_show_the_stored_value(monkeypatch, spans):
    stored = WorkflowRevisionData(uri=AGENT_URI, parameters=_parameters(LONG_VALUE))
    sent = mask_header_values({"data": {"parameters": _parameters(LONG_VALUE)}})
    sent = sent["data"]["parameters"]
    sent["agent"]["mcps"][0]["connection"]["type"] = "zzz"
    parameters, _ = await _run(monkeypatch, sent, stored=stored)
    connection = parameters["agent"]["mcps"][0]["connection"]
    assert connection["headers"] == {"X-Api-Key": LONG_VALUE}

    with pytest.raises(MCPConfigurationError) as refusal:
        await instrument()(make_agent_handler())(
            request=WorkflowInvokeRequest(), parameters=parameters
        )
    log = Mock()
    monkeypatch.setattr(normalizer, "log", log)
    answer = await normalizer.NormalizerMiddleware()._normalize_exception(refusal.value)

    # The error still names the entry and the field.
    assert refusal.value.index == 0
    assert "zzz" in str(refusal.value)
    # Neither the error nor an error it came from holds the value.
    assert refusal.value.__cause__ is None
    assert refusal.value.__context__ is None
    assert _shown_parts("".join(format_exception(refusal.value))) == []
    # Nor do the exported span, the log and the answer.
    (span,) = spans.get_finished_spans()
    assert [event.name for event in span.events] == ["exception"]
    assert _shown_parts(span.to_json()) == []
    log.warning.assert_called_once()
    assert _shown_parts(str(log.warning.call_args)) == []
    assert _shown_parts(answer.model_dump_json()) == []
