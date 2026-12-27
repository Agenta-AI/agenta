"""The root span records a workflow's configuration; an agent run records only its model."""

import json
from dataclasses import dataclass
from enum import Enum
from typing import Any, Dict
from unittest.mock import Mock, patch

import pytest
from pydantic import BaseModel, SecretStr, model_serializer

from agenta.sdk.contexts.tracing import TracingContext, tracing_context_manager
from agenta.sdk.decorators.tracing import instrument
from agenta.sdk.engines.tracing.spans import CustomSpan
from agenta.sdk.models.workflows import WorkflowInvokeRequest, WorkflowRequestData


def _root_span_attributes(parameters):
    raw_span = Mock()
    raw_span.parent = None

    def handler(messages=None):
        return None

    with tracing_context_manager(TracingContext(parameters=parameters)):
        instrument()._pre_instrument(CustomSpan(raw_span), handler, messages=[])

    attributes = {}
    for call in raw_span.set_attributes.call_args_list:
        attributes.update(call.kwargs["attributes"])
    return attributes


JSON_PREFIX = "@ag.type=json:"


def _configuration(attributes):
    """Rebuild the `ag.meta.configuration` object from the flattened span attributes."""
    prefix = "ag.meta.configuration."
    out = {}
    for key, value in attributes.items():
        if not key.startswith(prefix):
            continue
        if isinstance(value, str) and value.startswith(JSON_PREFIX):
            value = json.loads(value[len(JSON_PREFIX) :])
        node = out
        *path, leaf = key[len(prefix) :].split(".")
        for part in path:
            node = node.setdefault(part, {})
        node[leaf] = value
    return out


@patch("agenta.sdk.decorators.tracing.ag")
def test_agent_root_span_records_only_the_model_summary(mock_ag):
    mock_ag.tracing.redact = None
    parameters = {
        "agent": {
            "instructions": {"agents_md": "x" * 5000},
            "llm": {
                "model": "gpt-5-mini",
                "provider": "openai",
                "connection": {"mode": "agenta", "slug": "team-openai"},
                "extras": {"temperature": 0.2},
            },
            "skills": [{"name": "release-qa", "body": "x" * 5000, "files": []}],
            "tools": [{"name": "read_file"}],
        }
    }

    attributes = _root_span_attributes(parameters)

    assert _configuration(attributes) == {
        "agent": {
            "llm": {
                "model": "gpt-5-mini",
                "provider": "openai",
                "connection": {"mode": "agenta"},
            }
        }
    }


@patch("agenta.sdk.decorators.tracing.ag")
def test_agent_root_span_keeps_only_string_values(mock_ag):
    mock_ag.tracing.redact = None
    parameters = {
        "agent": {
            "llm": {"model": "opus", "connection": {"mode": {"nested": "x"}}},
        }
    }

    attributes = _root_span_attributes(parameters)

    assert _configuration(attributes) == {"agent": {"llm": {"model": "opus"}}}


@patch("agenta.sdk.decorators.tracing.ag")
def test_agent_root_span_without_llm_has_no_configuration(mock_ag):
    mock_ag.tracing.redact = None
    parameters = {"agent": {"skills": [{"name": "release-qa", "body": "x" * 5000}]}}

    attributes = _root_span_attributes(parameters)

    assert not any(key.startswith("ag.meta.configuration") for key in attributes)


@patch("agenta.sdk.decorators.tracing.ag")
def test_prompt_root_span_keeps_configuration(mock_ag):
    mock_ag.tracing.redact = None
    parameters = {"prompt": {"llm_config": {"model": "gpt-5-mini"}}}

    attributes = _root_span_attributes(parameters)

    assert any(key.startswith("ag.meta.configuration.prompt") for key in attributes)
    assert _configuration(attributes) == parameters


@patch("agenta.sdk.decorators.tracing.ag")
def test_a_custom_redactor_gets_the_request_in_its_own_type(mock_ag):
    mock_ag.tracing.redact = None
    seen = []

    def redact(name, field, io):
        seen.append(type(io["request"]))
        return io

    parameters = {"url": "https://a.example.com", "headers": {"K": "stored-value"}}
    request = WorkflowInvokeRequest(data=WorkflowRequestData(parameters=parameters))

    recorded = instrument(redact=redact)._redact(
        name="run", field="inputs", io={"request": request}
    )

    assert seen == [WorkflowInvokeRequest]
    assert "stored-value" not in str(recorded)
    assert "****" in str(recorded)


class _Kind(Enum):
    KEY = "stored-value"


class _Connection(BaseModel):
    headers: Dict[Any, Any]


@dataclass
class _Server:
    headers: Any


class _Unknown:
    def __repr__(self):
        return "stored-value"


class _Broken(BaseModel):
    @model_serializer
    def _dump(self):
        raise ValueError("stored-value")


@pytest.mark.parametrize(
    "value",
    [
        _Connection(headers={1: "stored-value"}),
        _Connection(headers={"K": b"stored-value"}),
        _Connection(headers={"K": _Kind.KEY}),
        _Connection(headers={"K": ["stored-value"]}),
        _Connection(headers={"K": SecretStr("stored-value")}),
        (_Connection(headers={"K": "stored-value"}),),
        {"servers": (_Server(headers={"K": "stored-value"}),)},
        _Server(headers=(("K", "stored-value"),)),
        _Server(headers="K: stored-value"),
        _Unknown(),
        _Broken(),
    ],
)
@pytest.mark.parametrize("field", ["parameters", "revision"])
@patch("agenta.sdk.decorators.tracing.ag")
def test_a_value_of_any_type_is_masked_and_keeps_the_other_inputs(
    mock_ag, field, value
):
    mock_ag.tracing.redact = None

    recorded = instrument()._redact(
        name="run", field="inputs", io={field: value, "question": "visible"}
    )

    assert "stored-value" not in repr(recorded)
    assert field in recorded
    assert recorded["question"] == "visible"


@patch("agenta.sdk.decorators.tracing.ag")
def test_ordinary_configuration_is_recorded_as_it_is(mock_ag):
    mock_ag.tracing.redact = None
    parameters = {"model": "x", "stop": ["a"], "limit": 5, "ratio": 0.5, "on": True}

    recorded = instrument()._redact(
        name="run", field="inputs", io={"parameters": parameters}
    )

    assert recorded == {"parameters": parameters}


@patch("agenta.sdk.decorators.tracing.ag")
def test_root_span_configuration_masks_header_values(mock_ag):
    mock_ag.tracing.redact = None
    parameters = {
        "target": {
            "url": "https://hooks.example.com",
            "headers": {"X-Api-Key": "stored-value", "Accept": "text/plain"},
        }
    }

    attributes = _root_span_attributes(parameters)

    assert "stored-value" not in str(attributes)
    assert _configuration(attributes)["target"]["headers"] == {
        "X-Api-Key": "****",
        "Accept": "text/plain",
    }
