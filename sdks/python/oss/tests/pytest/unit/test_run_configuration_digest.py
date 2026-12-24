"""The digest of the configuration a run executes."""

import json
from uuid import UUID

import pytest

from agenta.sdk.engines.running.digest import run_configuration_digest
from agenta.sdk.models.shared import Reference
from agenta.sdk.models.workflows import WorkflowRevisionData

REVISION_ID = "019faa90-c0b6-7310-9ab1-a31268c2163e"
REVISION = {
    "uri": "agenta:builtin:agent:v0",
    "url": "https://agent.example/v0",
    "headers": {"x": "1"},
    "script": None,
}
PARAMETERS = {"agent": {"model": "m", "tools": [{"name": "t"}], "note": None}}
REFERENCES = {
    "workflow": {"id": "019faa90-c0b6-7310-9ab1-a31268c2163a"},
    "workflow_revision": {"id": REVISION_ID, "version": "3"},
}


def _digest(**changes):
    values = {
        "revision": REVISION,
        "parameters": PARAMETERS,
        "references": REFERENCES,
        "run_id": "run-1",
        **changes,
    }
    return run_configuration_digest(**values)


def test_the_value_is_fixed():
    """Both sides of a rolling deploy must compute it the same way. Change the form's
    number together with this value."""
    assert (
        _digest() == "0b3511627766406582d15b2f053e0c0c9de7514f4ecb9a088fbbcbd7285b99cc"
    )


def _reversed(value):
    if isinstance(value, dict):
        return {key: _reversed(value[key]) for key in reversed(value)}
    return [_reversed(item) for item in value] if isinstance(value, list) else value


@pytest.mark.parametrize(
    "same",
    [
        {"parameters": _reversed(PARAMETERS)},
        {"revision": _reversed(REVISION)},
        {"revision": {k: v for k, v in REVISION.items() if v is not None}},
        {"revision": WorkflowRevisionData(**REVISION)},
        {"revision": {**REVISION, "parameters": {"ignored": True}}},
        {"parameters": json.loads(json.dumps(PARAMETERS))},
        {
            "references": {
                **REFERENCES,
                "workflow_revision": Reference(id=UUID(REVISION_ID)),
            }
        },
        {"references": {**REFERENCES, "environment": {"slug": "production"}}},
    ],
)
def test_equal_content_has_one_digest(same):
    assert _digest(**same) == _digest()


def _with(**agent):
    return {"parameters": {"agent": {**PARAMETERS["agent"], **agent}}}


@pytest.mark.parametrize(
    "other",
    [
        {"run_id": "run-2"},
        {"revision": {**REVISION, "uri": "agent"}},
        {"revision": {**REVISION, "url": "https://other.example/v0"}},
        {"revision": {**REVISION, "script": "print(1)"}},
        {"revision": {**REVISION, "headers": {"x": "2"}}},
        {"revision": {**REVISION, "headers": None}},
        {"references": {"workflow_revision": REFERENCES["workflow_revision"]}},
        {
            "references": {
                **REFERENCES,
                "workflow_revision": {"id": "019faa90-c0b6-7310-9ab1-a31268c2163f"},
            }
        },
        _with(model="n"),
        _with(tools=[]),
        _with(tools=[{"name": "t"}, {"name": "u"}]),
        _with(instructions="x"),
        _with(harness="other"),
        _with(connection={"slug": "c"}),
        {"parameters": {"agent": {"model": "m", "tools": [{"name": "t"}]}}},
        {"parameters": {}},
    ],
)
def test_other_content_has_another_digest(other):
    digest = _digest(**other)
    assert digest and digest != _digest()


def test_values_a_handler_can_tell_apart_have_different_digests():
    values = [
        1,
        1.0,
        True,
        "1",
        None,
        0,
        False,
        "",
        [],
        {},
        "é",
        "e\u0301",
        "\ud83d\ude00",
    ]
    digests = [_digest(parameters={"v": value}) for value in values]
    assert all(digests) and len(set(digests)) == len(values)
    assert _digest(parameters={}) not in digests


def test_large_numbers_and_unicode_survive_the_wire():
    parameters = {
        "ключ": "значение \u2028 \x00",
        "n": 2**70,
        "f": 0.1 + 0.2,
        "e": 1e-300,
    }
    wire = json.loads(json.dumps(parameters))
    assert _digest(parameters=wire) == _digest(parameters=parameters)


@pytest.mark.parametrize(
    "unprovable",
    [
        {"run_id": None},
        {"run_id": ""},
        {"revision": None},
        {"references": None},
        {"references": {"workflow": {"id": REVISION_ID}}},
        {"references": {"workflow_revision": {"slug": "r"}}},
        {"parameters": {"v": float("nan")}},
        {"parameters": {"v": float("inf")}},
        {"parameters": {"v": object()}},
    ],
)
def test_no_digest_without_a_run_a_revision_or_json(unprovable):
    assert _digest(**unprovable) is None
