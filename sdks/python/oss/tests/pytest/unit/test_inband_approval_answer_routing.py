"""A person's in-band approval answer is recorded on its interaction row before the run,
and the run continues the turn that paused.

The runner takes an approval decision only from a ``responded`` row. A caller that answers
a card inside the messages (the public Vercel ``tool-approval-response`` input) leaves no row,
so the service sends the answer to the respond route first, the route that the app uses,
with the caller's own credential, and the API decides whether that credential may answer.
The API stores a continuation of the paused execution and leaves it to this request, which
then runs under its execution id, command id and session turn id.
"""

import asyncio
import json
from unittest.mock import MagicMock, patch
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest
from starlette.requests import Request

import agenta as ag
from agenta.sdk.decorators import routing as routing_module
from agenta.sdk.decorators.routing import (
    MAX_INBAND_APPROVAL_ANSWERS,
    admit_session_input,
    apply_invoke_prelude,
    create_app,
    record_inband_approval_answers,
    route,
)
from agenta.sdk.middlewares.routing import auth as auth_module
from agenta.sdk.models.workflows import WorkflowInvokeRequest
from agenta.sdk.utils.cache import TTLLRUCache
from oss.tests.pytest.utils.workflow_runtime import (
    offline_workflow_runtime,
    unique_handler,
)

API = "https://platform.example/api"
REAL_ASYNC_CLIENT = httpx.AsyncClient


def _request(headers=None) -> Request:
    raw = [(k.lower().encode(), v.encode()) for k, v in (headers or {}).items()]
    request = Request(
        {
            "type": "http",
            "method": "POST",
            "path": "/invoke",
            "headers": raw,
            "query_string": b"",
        }
    )
    # What the auth middleware leaves behind: the EXCHANGED credential, never sent here.
    request.state.auth = {"credentials": "Secret exchanged-run-credential"}
    return request


def _admission(execution_id="exec-1"):
    """What the respond route answers when it stored a continuation for the caller."""
    return {
        "interaction": {},
        "command": {"id": f"cmd-{execution_id}", "state": "pending"},
        "execution": {
            "id": f"cont-{execution_id}",
            "state": "pending_delivery",
            "session_turn_id": "turn-start",
        },
    }


class _Response:
    def __init__(self, status_code, body=None):
        self.status_code = status_code
        self._body = body if body is not None else {}

    def json(self):
        return self._body


class _Client:
    """The interactions query answers one row per token, paused on `rows[token]`
    (`exec-1` by default). Each respond call takes the next of `responses`."""

    def __init__(self, responses, captured, rows):
        self.responses = list(responses)
        self.captured = captured
        self.rows = rows

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_args):
        return None

    async def post(self, url, **kwargs):
        self.captured.append({"url": url, **kwargs})
        if url.endswith("/sessions/interactions/query"):
            return _Response(
                200,
                {
                    "interactions": [
                        {"id": f"id-{token}", "token": token, "turn_id": execution}
                        for token, execution in self.rows.items()
                    ]
                },
            )
        response = self.responses.pop(0) if self.responses else 202
        if isinstance(response, Exception):
            raise response
        if isinstance(response, _Response):
            return response
        execution = url.split("/id-")[1].split("/")[0] if "/id-" in url else ""
        return _Response(
            response,
            _admission(self.rows.get(execution, "exec-1"))
            if response < 400
            else {"detail": "refused"},
        )


def _platform():
    connection = MagicMock()
    connection.base_url.return_value = API
    connection.timeout = 3
    return connection


def _resume(*answers, meta=None, history=()):
    """A resume whose current turn carries these approval envelopes."""
    return WorkflowInvokeRequest(
        session_id="session-1",
        meta=meta,
        data={
            "inputs": {
                "messages": [
                    *history,
                    {"role": "user", "content": "send the email"},
                    {
                        "role": "assistant",
                        "content": [
                            {
                                "type": "tool_result",
                                "toolCallId": tool_call_id,
                                "output": output,
                            }
                            for tool_call_id, output in answers
                        ],
                    },
                ]
            }
        },
    )


def _tokens(request):
    found = []
    for message in request.data.inputs["messages"]:
        content = message.get("content")
        for block in content if isinstance(content, list) else []:
            token = (block.get("output") or {}).get("interactionToken")
            if isinstance(token, str):
                found.append(token)
    return found


async def _record(req, request, responses=(), client_kwargs=None, rows=None):
    captured, _accepted = await _record_with_result(
        req, request, responses, client_kwargs, rows
    )
    return captured


async def _record_with_result(
    req, request, responses=(), client_kwargs=None, rows=None
):
    captured = []
    if rows is None:
        rows = {token: "exec-1" for token in _tokens(request)}

    def _client(**kwargs):
        if client_kwargs is not None:
            client_kwargs.update(kwargs)
        return _Client(responses, captured, rows)

    with (
        patch(
            "agenta.sdk.decorators.routing.PlatformConnection",
            return_value=_platform(),
        ),
        patch(
            "agenta.sdk.decorators.routing.httpx.AsyncClient",
            side_effect=_client,
        ),
    ):
        accepted = await record_inband_approval_answers(req, request)
    return captured, accepted


def _responds(captured):
    return [call for call in captured if call["url"].endswith("/respond")]


def _answered(captured):
    """(interaction id, answer) of every respond call, in order."""
    return [
        (item["interaction_id"], item["answer"])
        for call in _responds(captured)
        for item in call["json"]["answers"]
    ]


@pytest.mark.asyncio
async def test_an_api_key_answer_continues_the_paused_turn_with_the_original_credential():
    request = _resume(("tc-1", {"approved": True, "interactionToken": "tok-1"}))
    captured = await _record(_request({"Authorization": "ApiKey person-key"}), request)

    query, respond = captured
    assert query["url"] == f"{API}/sessions/interactions/query"
    assert query["json"] == {
        "query": {"session_id": "session-1", "kind": "user_approval"}
    }
    assert respond["url"] == f"{API}/sessions/interactions/id-tok-1/respond"
    # The caller's own credential, not the one the middleware exchanged it for.
    assert respond["headers"]["Authorization"] == "ApiKey person-key"
    assert respond["headers"]["Idempotency-Key"].startswith("inband-approval:exec-1:")
    assert respond["json"] == {
        "answers": [
            {
                "interaction_id": "id-tok-1",
                "answer": {"approved": True, "tool_call_id": "tc-1"},
            }
        ],
        "expected_execution_id": "exec-1",
        "delivery": "caller",
    }
    # The run is the continuation the API stored: the execution after the paused one,
    # in the turn that paused, so the turn's end reaches whoever waits on that turn.
    assert request.meta == {
        "run_id": "cont-exec-1",
        "control_command_id": "cmd-exec-1",
        "session_turn_id": "turn-start",
    }


@pytest.mark.asyncio
async def test_a_retried_answer_sends_the_same_idempotency_key():
    first = await _record(
        _request({"Authorization": "ApiKey person-key"}),
        _resume(("tc-1", {"approved": True, "interactionToken": "tok-1"})),
    )
    second = await _record(
        _request({"Authorization": "ApiKey person-key"}),
        _resume(("tc-1", {"approved": True, "interactionToken": "tok-1"})),
    )

    assert (
        _responds(first)[0]["headers"]["Idempotency-Key"]
        == _responds(second)[0]["headers"]["Idempotency-Key"]
    )


@pytest.mark.asyncio
async def test_a_denial_is_recorded_as_denied():
    captured = await _record(
        _request({"Authorization": "ApiKey person-key"}),
        _resume(("tc-1", {"approved": False, "interactionToken": "tok-1"})),
    )

    assert _answered(captured) == [
        ("id-tok-1", {"approved": False, "tool_call_id": "tc-1"})
    ]


@pytest.mark.asyncio
async def test_a_refused_answer_does_not_raise_and_runs_as_before():
    # A run credential answering in-band: the API refuses it, the row stays pending, and
    # nothing raises, so the run starts and the gate shows the card again.
    request = _resume(("tc-1", {"approved": True, "interactionToken": "tok-1"}))
    captured = await _record(
        _request({"Authorization": "Secret run-credential"}),
        request,
        responses=[403],
    )

    assert len(_responds(captured)) == 1
    assert _responds(captured)[0]["headers"]["Authorization"] == (
        "Secret run-credential"
    )
    assert request.meta is None


@pytest.mark.asyncio
async def test_an_answer_that_leaves_another_gate_waiting_runs_as_before():
    # The turn paused on two gates and the request answers one: the API stores the
    # answer and no continuation yet.
    request = _resume(("tc-1", {"approved": True, "interactionToken": "tok-1"}))
    waiting = _Response(
        202,
        {
            "interaction": {},
            "command": None,
            "execution": {"id": "exec-1", "state": "awaiting_interactions"},
        },
    )
    captured = await _record(
        _request({"Authorization": "ApiKey person-key"}), request, responses=[waiting]
    )

    assert len(_responds(captured)) == 1
    assert request.meta is None


@pytest.mark.asyncio
async def test_an_answer_that_leaves_another_gate_waiting_is_not_new_input():
    # The answer was stored: the request answers the paused turn, so the invoke routes
    # must not admit it as new input (with `on_busy: queue` it would queue a second run).
    request = _resume(("tc-1", {"approved": True, "interactionToken": "tok-1"}))
    request.on_busy = "queue"
    waiting = _Response(
        202,
        {
            "interaction": {},
            "command": None,
            "execution": {"id": "exec-1", "state": "awaiting_interactions"},
        },
    )
    _captured, accepted = await _record_with_result(
        _request({"Authorization": "ApiKey person-key"}), request, responses=[waiting]
    )

    assert accepted is True


@pytest.mark.asyncio
async def test_a_refused_answer_is_still_admitted_as_input():
    _captured, accepted = await _record_with_result(
        _request({"Authorization": "Secret run-credential"}),
        _resume(("tc-1", {"approved": True, "interactionToken": "tok-1"})),
        responses=[403],
    )

    assert accepted is False


@pytest.mark.asyncio
async def test_a_replayed_answer_carries_the_continuation_that_already_ran():
    # The client lost the response and resends the same transcript. The respond route
    # returns the continuation its answers already started. The request carries that
    # command, so the runner refuses a second run instead of starting a new turn.
    request = _resume(("tc-1", {"approved": True, "interactionToken": "tok-1"}))
    applied = _Response(
        202,
        {
            "interaction": {},
            "command": {"id": "cmd-exec-1", "state": "applied"},
            "execution": {
                "id": "cont-exec-1",
                "state": "pending_delivery",
                "session_turn_id": "turn-start",
            },
        },
    )
    await _record(
        _request({"Authorization": "ApiKey person-key"}), request, responses=[applied]
    )

    assert request.meta == {
        "run_id": "cont-exec-1",
        "control_command_id": "cmd-exec-1",
        "session_turn_id": "turn-start",
    }


@pytest.mark.asyncio
async def test_the_invoke_route_skips_admission_for_a_recorded_answer():
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from agenta.sdk.decorators.routing import route

    app = FastAPI()

    @app.middleware("http")
    async def _fake_auth(request, call_next):
        request.state.auth = {}
        return await call_next(request)

    async def handler(messages: list | None = None):
        return "ran"

    route("/", app=app)(handler)
    admit = MagicMock()

    async def _admit(*_args, **_kwargs):
        admit()
        return None

    async def _recorded(*_args, **_kwargs):
        return True

    with (
        patch(
            "agenta.sdk.decorators.routing.record_inband_approval_answers",
            side_effect=_recorded,
        ),
        patch(
            "agenta.sdk.decorators.routing.admit_session_input",
            side_effect=_admit,
        ),
    ):
        # Only the admission matters here; the workflow's own run is out of scope.
        TestClient(app).post(
            "/invoke",
            json={
                "session_id": "session-1",
                "on_busy": "queue",
                "data": {"inputs": {"messages": []}},
            },
        )

    admit.assert_not_called()


@pytest.mark.asyncio
async def test_an_unreachable_api_does_not_stop_the_run():
    request = _resume(("tc-1", {"approved": True, "interactionToken": "tok-1"}))
    captured = await _record(
        _request({"Authorization": "ApiKey person-key"}),
        request,
        responses=[httpx.ConnectError("down")],
    )

    assert len(_responds(captured)) == 1
    assert request.meta is None


@pytest.mark.asyncio
async def test_a_delivery_the_api_made_itself_is_not_recorded_again():
    # The respond route already stored the answer before it dispatched this resume.
    for meta in ({"control_command_id": "cmd-1"}, {"promoted_input_id": "in-1"}):
        captured = await _record(
            _request({"Authorization": "Secret run-credential"}),
            _resume(
                ("tc-1", {"approved": True, "interactionToken": "tok-1"}),
                meta=meta,
            ),
        )
        assert captured == []


@pytest.mark.asyncio
async def test_a_continuation_skips_the_busy_admission():
    # The paused turn makes the session busy; its continuation must not queue behind it.
    request = _resume(
        ("tc-1", {"approved": True, "interactionToken": "tok-1"}),
        meta={"run_id": "cont-1", "control_command_id": "cmd-1"},
    )
    request.on_busy = "queue"

    with patch("agenta.sdk.decorators.routing.PlatformConnection") as connection:
        assert await admit_session_input(_request(), request, "ApiKey key") is None
    connection.assert_not_called()


@pytest.mark.asyncio
async def test_only_answers_with_a_token_in_the_current_turn_are_recorded():
    earlier_turn = [
        {"role": "user", "content": "first"},
        {
            "role": "assistant",
            "content": [
                {
                    "type": "tool_result",
                    "toolCallId": "tc-old",
                    "output": {"approved": True, "interactionToken": "tok-old"},
                }
            ],
        },
    ]
    captured = await _record(
        _request({"Authorization": "ApiKey person-key"}),
        _resume(
            ("tc-1", {"approved": True, "interactionToken": "tok-1"}),
            ("tc-1", {"approved": True, "interactionToken": "tok-1"}),
            ("tc-2", {"approved": True}),
            ("tc-3", {"result": "a tool's own output"}),
            history=earlier_turn,
        ),
    )

    assert [interaction for interaction, _ in _answered(captured)] == ["id-tok-1"]


@pytest.mark.asyncio
async def test_an_unknown_token_is_not_answered():
    captured = await _record(
        _request({"Authorization": "ApiKey person-key"}),
        _resume(("tc-1", {"approved": True, "interactionToken": "tok-1"})),
        rows={},
    )

    assert _responds(captured) == []


@pytest.mark.asyncio
async def test_no_credential_means_nothing_is_sent():
    captured = await _record(
        _request(),
        _resume(("tc-1", {"approved": True, "interactionToken": "tok-1"})),
    )

    assert captured == []


@pytest.mark.asyncio
async def test_the_public_vercel_approval_response_part_is_recorded():
    # The documented input: a `tool-approval-response` part whose `approvalId` is the row's
    # token, as the old app and API key callers send it.
    req = _request(
        {"Authorization": "ApiKey person-key", "x-ag-messages-format": "vercel"}
    )
    request = WorkflowInvokeRequest(
        session_id="session-1",
        data={
            "inputs": {
                "messages": [
                    {
                        "id": "u1",
                        "role": "user",
                        "parts": [{"type": "text", "text": "send it"}],
                    },
                    {
                        "id": "a1",
                        "role": "assistant",
                        "parts": [
                            {
                                "type": "tool-approval-response",
                                "toolCallId": "tc-1",
                                "approvalId": "tok-1",
                                "approved": True,
                            }
                        ],
                    },
                ]
            }
        },
    )
    apply_invoke_prelude(req, request)

    captured = await _record(req, request, rows={"tok-1": "exec-1"})

    assert _answered(captured) == [
        ("id-tok-1", {"approved": True, "tool_call_id": "tc-1"})
    ]


@pytest.mark.asyncio
async def test_a_browser_session_cookie_is_sent_when_there_is_no_header():
    req = Request(
        {
            "type": "http",
            "method": "POST",
            "path": "/invoke",
            "headers": [(b"cookie", b"sAccessToken=person-session")],
            "query_string": b"project_id=project-1",
        }
    )
    client_kwargs = {}
    captured = await _record(
        req,
        _resume(("tc-1", {"approved": True, "interactionToken": "tok-1"})),
        client_kwargs=client_kwargs,
    )

    assert client_kwargs["cookies"] == {"sAccessToken": "person-session"}
    for call in captured:
        assert "Authorization" not in call["headers"]
        assert call["params"] == {"project_id": "project-1"}


@pytest.mark.asyncio
async def test_an_answered_vercel_tool_part_is_recorded():
    # The inline form: the AI SDK keeps the decision on the tool part itself.
    req = _request(
        {"Authorization": "ApiKey person-key", "x-ag-messages-format": "vercel"}
    )
    request = WorkflowInvokeRequest(
        session_id="session-1",
        data={
            "inputs": {
                "messages": [
                    {
                        "id": "u1",
                        "role": "user",
                        "parts": [{"type": "text", "text": "send it"}],
                    },
                    {
                        "id": "a1",
                        "role": "assistant",
                        "parts": [
                            {
                                "type": "tool-send_email",
                                "toolCallId": "tc-1",
                                "state": "approval-responded",
                                "input": {"to": "sam"},
                                "approval": {"id": "tok-1", "approved": False},
                            }
                        ],
                    },
                ]
            }
        },
    )
    apply_invoke_prelude(req, request)

    captured = await _record(req, request, rows={"tok-1": "exec-1"})

    assert _answered(captured) == [
        ("id-tok-1", {"approved": False, "tool_call_id": "tc-1"})
    ]


@pytest.mark.asyncio
async def test_a_chat_request_with_no_answer_sends_nothing_and_does_not_raise():
    # A chat workflow in a session: an assistant message with `content: null` and tool
    # calls is valid input and must reach the workflow untouched.
    request = WorkflowInvokeRequest(
        session_id="session-1",
        data={
            "inputs": {
                "messages": [
                    {"role": "user", "content": "weather?"},
                    {
                        "role": "assistant",
                        "content": None,
                        "tool_calls": [{"id": "c1", "type": "function"}],
                    },
                    {"role": "tool", "tool_call_id": "c1", "content": "sunny"},
                ]
            }
        },
    )

    captured = await _record(_request({"Authorization": "ApiKey person-key"}), request)

    assert captured == []


@pytest.mark.asyncio
async def test_an_answer_with_no_tool_call_id_is_not_recorded():
    captured = await _record(
        _request({"Authorization": "ApiKey person-key"}),
        _resume((None, {"approved": True, "interactionToken": "tok-1"})),
    )

    assert captured == []


@pytest.mark.asyncio
async def test_one_request_records_a_bounded_number_of_answers():
    answers = [
        (f"tc-{i}", {"approved": True, "interactionToken": f"tok-{i}"})
        for i in range(MAX_INBAND_APPROVAL_ANSWERS + 10)
    ]
    captured = await _record(
        _request({"Authorization": "ApiKey person-key"}),
        _resume(*answers),
    )

    ids = [interaction for interaction, _ in _answered(captured)]
    assert len(ids) == MAX_INBAND_APPROVAL_ANSWERS
    # The newest answer is always inside the bound, so a resent turn whose settled answers
    # come first still records the one the person just gave.
    assert ids[-1] == f"id-tok-{MAX_INBAND_APPROVAL_ANSWERS + 9}"
    assert "id-tok-0" not in ids


@pytest.mark.asyncio
async def test_the_api_asking_to_slow_down_stops_the_recording():
    request = _resume(
        ("tc-1", {"approved": True, "interactionToken": "tok-1"}),
        ("tc-2", {"approved": True, "interactionToken": "tok-2"}),
    )
    captured = await _record(
        _request({"Authorization": "ApiKey person-key"}),
        request,
        responses=[429, 202],
        rows={"tok-1": "exec-1", "tok-2": "exec-2"},
    )

    assert len(_responds(captured)) == 1
    assert request.meta is None


@pytest.mark.asyncio
async def test_inband_answers_recorded_marker_skips_inband_recording():
    request = _resume(
        ("tc-1", {"approved": True, "interactionToken": "tok-1"}),
        meta={"inband_answers_recorded": True},
    )
    captured, accepted = await _record_with_result(
        _request({"Authorization": "ApiKey person-key"}),
        request,
    )

    assert accepted is False
    assert captured == []


@pytest.mark.asyncio
async def test_inband_answers_recorded_marker_skips_session_input_admission():
    request = _resume(
        ("tc-1", {"approved": True, "interactionToken": "tok-1"}),
        meta={"inband_answers_recorded": True},
    )
    request.on_busy = "queue"

    with patch("agenta.sdk.decorators.routing.PlatformConnection") as connection:
        result = await admit_session_input(_request(), request, "ApiKey person-key")

    assert result is None
    connection.assert_not_called()


@pytest.mark.asyncio
async def test_inband_answers_recorded_non_boolean_does_not_skip():
    for marker in ("true", 1):
        record_request = _resume(
            ("tc-1", {"approved": True, "interactionToken": "tok-1"}),
            meta={"inband_answers_recorded": marker},
        )
        captured, accepted = await _record_with_result(
            _request({"Authorization": "ApiKey person-key"}),
            record_request,
        )
        assert accepted is True
        assert _answered(captured) == [
            ("id-tok-1", {"approved": True, "tool_call_id": "tc-1"})
        ]

        admit_request = _resume(
            ("tc-1", {"approved": True, "interactionToken": "tok-1"}),
            meta={"inband_answers_recorded": marker},
        )
        admit_request.on_busy = "queue"
        admit_calls = []
        connection = _platform()
        connection.headers.return_value = {"Authorization": "ApiKey person-key"}
        with (
            patch(
                "agenta.sdk.decorators.routing.PlatformConnection",
                return_value=connection,
            ),
            patch(
                "agenta.sdk.decorators.routing.httpx.AsyncClient",
                return_value=_Client(
                    [_Response(200, {"execution_id": "exec-admitted"})],
                    admit_calls,
                    {},
                ),
            ),
        ):
            result = await admit_session_input(
                _request(), admit_request, "ApiKey person-key"
            )

        assert result is None
        assert len(admit_calls) == 1
        assert admit_calls[0]["url"] == f"{API}/sessions/control/inputs/admit"
        assert admit_request.meta["run_id"] == "exec-admitted"


@pytest.mark.asyncio
async def test_x_ag_credentials_precedence_in_record_inband_approval_answers():
    for raw_headers, expected_auth in (
        (
            [(b"x-ag-credentials", b"ApiKey key-a")],
            "ApiKey key-a",
        ),
        (
            [
                (b"x-ag-credentials", b"ApiKey key-a"),
                (b"authorization", b"ApiKey key-b"),
                (b"cookie", b"sAccessToken=cookie-c"),
            ],
            "ApiKey key-a",
        ),
        (
            [
                (b"authorization", b"ApiKey key-b"),
                (b"x-ag-credentials", b"ApiKey key-a"),
                (b"cookie", b"sAccessToken=cookie-c"),
            ],
            "ApiKey key-a",
        ),
        (
            [
                (b"authorization", b"ApiKey key-b"),
                (b"cookie", b"sAccessToken=cookie-c"),
            ],
            "ApiKey key-b",
        ),
    ):
        req = Request(
            {
                "type": "http",
                "method": "POST",
                "path": "/invoke",
                "headers": raw_headers,
                "query_string": b"",
            }
        )
        req.state.forward_user_runs = True
        client_kwargs = {}
        captured = await _record(
            req,
            _resume(("tc-1", {"approved": True, "interactionToken": "tok-1"})),
            client_kwargs=client_kwargs,
        )

        assert client_kwargs["cookies"] is None
        assert len(captured) == 2
        for call in captured:
            assert call["headers"]["Authorization"] == expected_auth


@pytest.mark.asyncio
async def test_switch_off_record_inband_approval_answers_ignores_x_ag_credentials(
    monkeypatch,
):
    # With forwarding off, ignore X-AG-Credentials and read Authorization and cookie independently.
    xag_only = Request(
        {
            "type": "http",
            "method": "POST",
            "path": "/invoke",
            "headers": [(b"x-ag-credentials", b"ApiKey key-a")],
            "query_string": b"",
        }
    )
    xag_only.state.forward_user_runs = False
    captured_none, accepted_none = await _record_with_result(
        xag_only,
        _resume(("tc-1", {"approved": True, "interactionToken": "tok-1"})),
    )
    assert accepted_none is False
    assert captured_none == []

    xag_and_auth = Request(
        {
            "type": "http",
            "method": "POST",
            "path": "/invoke",
            "headers": [
                (b"x-ag-credentials", b"ApiKey key-a"),
                (b"authorization", b"ApiKey key-b"),
            ],
            "query_string": b"",
        }
    )
    xag_and_auth.state.forward_user_runs = False
    client_kwargs = {}
    captured_auth = await _record(
        xag_and_auth,
        _resume(("tc-1", {"approved": True, "interactionToken": "tok-1"})),
        client_kwargs=client_kwargs,
    )
    assert client_kwargs["cookies"] is None
    assert len(captured_auth) == 2
    assert all(
        call["headers"]["Authorization"] == "ApiKey key-b" for call in captured_auth
    )

    xag_and_cookie = Request(
        {
            "type": "http",
            "method": "POST",
            "path": "/invoke",
            "headers": [
                (b"x-ag-credentials", b"ApiKey key-a"),
                (b"cookie", b"sAccessToken=cookie-c"),
            ],
            "query_string": b"",
        }
    )
    xag_and_cookie.state.forward_user_runs = False
    cookie_client_kwargs = {}
    captured_cookie = await _record(
        xag_and_cookie,
        _resume(("tc-1", {"approved": True, "interactionToken": "tok-1"})),
        client_kwargs=cookie_client_kwargs,
    )
    assert cookie_client_kwargs["cookies"] == {"sAccessToken": "cookie-c"}
    assert len(captured_cookie) == 2
    assert all("Authorization" not in call["headers"] for call in captured_cookie)

    auth_and_cookie = Request(
        {
            "type": "http",
            "method": "POST",
            "path": "/invoke",
            "headers": [
                (b"x-ag-credentials", b"ApiKey key-a"),
                (b"authorization", b"ApiKey key-b"),
                (b"cookie", b"sAccessToken=cookie-c"),
            ],
            "query_string": b"",
        }
    )
    auth_and_cookie.state.forward_user_runs = False
    both_client_kwargs = {}
    captured_both = await _record(
        auth_and_cookie,
        _resume(("tc-1", {"approved": True, "interactionToken": "tok-1"})),
        client_kwargs=both_client_kwargs,
    )
    assert both_client_kwargs["cookies"] == {"sAccessToken": "cookie-c"}
    assert len(captured_both) == 2
    assert all(
        call["headers"]["Authorization"] == "ApiKey key-b" for call in captured_both
    )

    # End-to-end through default create_app() (forward_user_runs=False): AuthMiddleware
    # propagates forward_user_runs=False on request.state so record_inband_approval_answers
    # ignores X-AG-Credentials and uses Authorization.
    monkeypatch.setattr(auth_module, "_AUTH_ENABLED", True)
    monkeypatch.setattr(auth_module, "_CACHE_ENABLED", False)
    monkeypatch.setattr(auth_module, "_RUNTIME_KEY", "runtime-key-for-tests")
    monkeypatch.setattr(
        ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "host", "http://agenta.test"
    )
    monkeypatch.setattr(ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "scope_type", None)
    monkeypatch.setattr(ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "scope_id", None)

    exchange_calls = []
    interaction_calls = []

    async def _exchange_get(url, **kwargs):
        exchange_calls.append({"url": url, **kwargs})
        resp = _Response(200, {"effect": "allow", "credentials": "Secret exchanged"})
        resp.headers = {}
        return resp

    monkeypatch.setattr(
        httpx,
        "AsyncClient",
        lambda **_kwargs: _CombinedHttpClient(
            _exchange_get, [202], interaction_calls, {"tok-1": "exec-1"}
        ),
    )
    monkeypatch.setattr(routing_module, "PlatformConnection", _platform)

    app = create_app()
    assert app.state.forward_user_runs is False

    async def _wf(inputs=None):
        return {"ok": True}

    route("/agent/v0", app=app)(unique_handler(_wf))

    with offline_workflow_runtime(monkeypatch):
        async with REAL_ASYNC_CLIENT(
            transport=httpx.ASGITransport(app=app),
            base_url="http://services.test",
        ) as client:
            resp = await asyncio.wait_for(
                client.post(
                    "/agent/v0/invoke",
                    headers={
                        "X-AG-Credentials": "ApiKey ignored-xag",
                        "Authorization": "ApiKey real-auth",
                        "Accept": "application/json",
                        "x-ag-messages-format": "vercel",
                    },
                    json={
                        "session_id": "session-1",
                        "data": {"inputs": {"messages": _vercel_approval_messages()}},
                    },
                ),
                timeout=5.0,
            )

    assert resp.status_code == 200
    # With forwarding off, each auth middleware hop exchanges with the runtime key
    # and no without_grants param.
    expected_headers = {
        "Authorization": "ApiKey real-auth",
        "X-Agenta-Runtime-Key": "runtime-key-for-tests",
    }
    assert len(exchange_calls) == 2
    assert all(call["headers"] == expected_headers for call in exchange_calls)
    assert all(
        "without_grants" not in (call.get("params") or {}) for call in exchange_calls
    )
    assert len(interaction_calls) == 2
    assert all(
        call["headers"]["Authorization"] == "ApiKey real-auth"
        for call in interaction_calls
    )


def _vercel_approval_messages(
    *,
    assistant_id: str = "msg-paused-42",
    token: str = "tok-1",
    approved: bool = True,
):
    return [
        {
            "id": "u1",
            "role": "user",
            "parts": [{"type": "text", "text": "send the email"}],
        },
        {
            "id": assistant_id,
            "role": "assistant",
            "parts": [
                {
                    "type": "tool-approval-response",
                    "toolCallId": "tc-1",
                    "approvalId": token,
                    "approved": approved,
                }
            ],
        },
    ]


class _CombinedHttpClient(_Client):
    """Fake httpx.AsyncClient handling both auth GETs and interaction POSTs."""

    def __init__(self, get_handler, responses, captured, rows):
        super().__init__(responses, captured, rows)
        self._get_handler = get_handler

    async def get(self, url, **kwargs):
        return await self._get_handler(url, **kwargs)


class _ForwardBridgeClient:
    """In-memory httpx client double for forward_user_invoke in approval tests."""

    def __init__(self, handler) -> None:
        self._real = REAL_ASYNC_CLIENT()
        self._handler = handler

    def build_request(
        self, method: str, url: str, *, content: bytes = b"", headers=None
    ):
        return self._real.build_request(method, url, content=content, headers=headers)

    async def send(self, request: httpx.Request, *, stream: bool = False):
        assert stream is True
        return await self._handler(request)

    async def aclose(self) -> None:
        await self._real.aclose()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("raw_headers", "expected_auth"),
    [
        ([(b"x-ag-credentials", b"ApiKey key-a")], "ApiKey key-a"),
        (
            [
                (b"x-ag-credentials", b"ApiKey key-a"),
                (b"authorization", b"ApiKey key-b"),
            ],
            "ApiKey key-a",
        ),
        (
            [
                (b"authorization", b"ApiKey key-b"),
                (b"x-ag-credentials", b"ApiKey key-a"),
            ],
            "ApiKey key-a",
        ),
    ],
)
async def test_forwarded_approval_without_run_service_stores_no_answer_and_does_not_forward(
    monkeypatch, raw_headers, expected_auth
):
    monkeypatch.setattr(auth_module, "_AUTH_ENABLED", True)
    monkeypatch.setattr(auth_module, "_CACHE_ENABLED", True)
    monkeypatch.setattr(auth_module, "_cache", TTLLRUCache())
    monkeypatch.setattr(
        ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "host", "http://agenta.test"
    )
    monkeypatch.setattr(ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "scope_type", None)
    monkeypatch.setattr(ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "scope_id", None)

    exchange_calls = []
    interaction_calls = []
    forward_calls = []
    denial = {"code": "access_denied", "message": "no run_service"}

    async def _precheck_get(url, **kwargs):
        exchange_calls.append({"url": url, **kwargs})
        resp = _Response(403, {"detail": denial})
        resp.headers = {}
        return resp

    async def _forward_handler(request: httpx.Request) -> httpx.Response:
        forward_calls.append(request)
        return httpx.Response(200, json={"ok": True})

    monkeypatch.setattr(
        httpx,
        "AsyncClient",
        lambda **_kwargs: _CombinedHttpClient(_precheck_get, [], interaction_calls, {}),
    )
    monkeypatch.setattr(routing_module, "PlatformConnection", _platform)
    monkeypatch.setattr(
        routing_module,
        "_default_forward_client_factory",
        lambda _url: _ForwardBridgeClient(_forward_handler),
    )

    app = create_app(forward_user_runs=True)

    async def _wf(inputs=None):
        return {"ran": True}

    route("/agent/v0", app=app)(unique_handler(_wf))

    payload = json.dumps(
        {
            "session_id": "session-1",
            "data": {"inputs": {"messages": _vercel_approval_messages()}},
        }
    ).encode("utf-8")

    headers_list = [
        *raw_headers,
        (b"x-ag-messages-format", b"vercel"),
        (b"content-type", b"application/json"),
    ]
    sent_body = False

    async def _receive():
        nonlocal sent_body
        if not sent_body:
            sent_body = True
            return {"type": "http.request", "body": payload, "more_body": False}
        return {"type": "http.disconnect"}

    messages = []

    async def _send(msg):
        messages.append(msg)

    await asyncio.wait_for(
        app(
            {
                "type": "http",
                "asgi": {"version": "3.0", "spec_version": "2.4"},
                "http_version": "1.1",
                "method": "POST",
                "scheme": "http",
                "path": "/agent/v0/invoke",
                "raw_path": b"/agent/v0/invoke",
                "root_path": "",
                "query_string": b"",
                "headers": headers_list,
            },
            _receive,
            _send,
        ),
        timeout=5.0,
    )

    start = next(m for m in messages if m["type"] == "http.response.start")
    assert start["status"] == 403
    assert len(exchange_calls) == 1
    assert exchange_calls[0]["headers"] == {"Authorization": expected_auth}
    assert exchange_calls[0]["params"]["without_grants"] == "true"
    assert interaction_calls == []
    assert forward_calls == []


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "forged_meta",
    [
        pytest.param({"inband_answers_recorded": True}, id="inband_answers_recorded"),
        pytest.param({"control_command_id": "cmd-forged"}, id="control_command_id"),
        pytest.param({"promoted_input_id": "in-forged"}, id="promoted_input_id"),
    ],
)
async def test_forwarded_approval_without_run_service_refuses_with_hand_set_meta_markers(
    monkeypatch, forged_meta
):
    monkeypatch.setattr(auth_module, "_AUTH_ENABLED", True)
    monkeypatch.setattr(auth_module, "_CACHE_ENABLED", True)
    monkeypatch.setattr(auth_module, "_cache", TTLLRUCache())
    monkeypatch.setattr(
        ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "host", "http://agenta.test"
    )
    monkeypatch.setattr(ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "scope_type", None)
    monkeypatch.setattr(ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "scope_id", None)

    exchange_calls = []
    interaction_calls = []
    forward_calls = []
    denial = {"code": "access_denied", "message": "no run_service"}

    async def _precheck_get(url, **kwargs):
        exchange_calls.append({"url": url, **kwargs})
        resp = _Response(403, {"detail": denial})
        resp.headers = {}
        return resp

    async def _forward_handler(request: httpx.Request) -> httpx.Response:
        forward_calls.append(request)
        return httpx.Response(200, json={"ok": True})

    monkeypatch.setattr(
        httpx,
        "AsyncClient",
        lambda **_kwargs: _CombinedHttpClient(_precheck_get, [], interaction_calls, {}),
    )
    monkeypatch.setattr(routing_module, "PlatformConnection", _platform)
    monkeypatch.setattr(
        routing_module,
        "_default_forward_client_factory",
        lambda _url: _ForwardBridgeClient(_forward_handler),
    )

    app = create_app(forward_user_runs=True)

    async def _wf(inputs=None):
        return {"ran": True}

    route("/agent/v0", app=app)(unique_handler(_wf))

    async with REAL_ASYNC_CLIENT(
        transport=httpx.ASGITransport(app=app),
        base_url="http://services.test",
    ) as client:
        resp = await asyncio.wait_for(
            client.post(
                "/agent/v0/invoke",
                headers={
                    "X-AG-Credentials": "ApiKey caller-a",
                    "Authorization": "ApiKey caller-b",
                    "x-ag-messages-format": "vercel",
                },
                json={
                    "session_id": "session-1",
                    "meta": forged_meta,
                    "data": {"inputs": {"messages": _vercel_approval_messages()}},
                },
            ),
            timeout=5.0,
        )

    assert resp.status_code == 403
    assert resp.json() == {"detail": denial}
    assert len(exchange_calls) == 1
    assert exchange_calls[0]["headers"] == {"Authorization": "ApiKey caller-a"}
    assert exchange_calls[0]["params"]["without_grants"] == "true"
    assert interaction_calls == []
    assert forward_calls == []


@pytest.mark.asyncio
async def test_forwarded_approval_bypasses_cache_on_second_request_and_refuses(
    monkeypatch,
):
    monkeypatch.setattr(auth_module, "_AUTH_ENABLED", True)
    monkeypatch.setattr(auth_module, "_CACHE_ENABLED", True)
    monkeypatch.setattr(auth_module, "_cache", TTLLRUCache())
    monkeypatch.setattr(
        ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "host", "http://agenta.test"
    )
    monkeypatch.setattr(ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "scope_type", None)
    monkeypatch.setattr(ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "scope_id", None)

    precheck_responses = [
        _Response(200, {"effect": "allow", "credentials": "Secret ungranted"}),
        _Response(403, {"detail": {"code": "access_denied", "message": "revoked"}}),
    ]
    for r in precheck_responses:
        r.headers = {}

    exchange_calls = []
    interaction_calls = []
    forward_calls = []

    async def _precheck_get(url, **kwargs):
        exchange_calls.append({"url": url, **kwargs})
        return precheck_responses.pop(0)

    async def _forward_handler(request: httpx.Request) -> httpx.Response:
        forward_calls.append(request)
        return httpx.Response(200, json={"forwarded": True})

    monkeypatch.setattr(
        httpx,
        "AsyncClient",
        lambda **_kwargs: _CombinedHttpClient(
            _precheck_get, [202], interaction_calls, {"tok-1": "exec-1"}
        ),
    )
    monkeypatch.setattr(routing_module, "PlatformConnection", _platform)
    monkeypatch.setattr(
        routing_module,
        "_default_forward_client_factory",
        lambda _url: _ForwardBridgeClient(_forward_handler),
    )

    app = create_app(forward_user_runs=True)

    async def _wf(inputs=None):
        return {"ran": True}

    route("/agent/v0", app=app)(unique_handler(_wf))

    headers = {
        "X-AG-Credentials": "ApiKey caller-a",
        "Authorization": "ApiKey caller-b",
        "x-ag-messages-format": "vercel",
    }
    payload = {
        "session_id": "session-1",
        "data": {"inputs": {"messages": _vercel_approval_messages()}},
    }

    async with REAL_ASYNC_CLIENT(
        transport=httpx.ASGITransport(app=app),
        base_url="http://services.test",
    ) as client:
        first = await asyncio.wait_for(
            client.post("/agent/v0/invoke", headers=headers, json=payload),
            timeout=5.0,
        )
        second = await asyncio.wait_for(
            client.post("/agent/v0/invoke", headers=headers, json=payload),
            timeout=5.0,
        )

    assert first.status_code == 200
    assert second.status_code == 403
    assert len(exchange_calls) == 2
    assert all(
        c["headers"] == {"Authorization": "ApiKey caller-a"} for c in exchange_calls
    )
    assert all(c["params"]["without_grants"] == "true" for c in exchange_calls)
    # Only the first request recorded the answer and forwarded.
    assert len(interaction_calls) == 2
    assert all(
        c["headers"]["Authorization"] == "ApiKey caller-a" for c in interaction_calls
    )
    assert len(forward_calls) == 1
    assert forward_calls[0].headers["authorization"] == "ApiKey caller-a"
    assert "x-ag-credentials" not in forward_calls[0].headers


@pytest.mark.asyncio
async def test_forwarded_final_approval_continuation_preserves_assistant_message_id_in_sse_start(
    monkeypatch,
):
    monkeypatch.setattr(auth_module, "_AUTH_ENABLED", True)
    monkeypatch.setattr(auth_module, "_CACHE_ENABLED", False)
    monkeypatch.setattr(
        ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "host", "http://agenta.test"
    )
    monkeypatch.setattr(ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "scope_type", None)
    monkeypatch.setattr(ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "scope_id", None)

    exchange_calls = []
    interaction_calls = []
    admit_calls = []
    forwarded_bodies = []

    async def _exchange_get(url, **kwargs):
        exchange_calls.append({"url": url, **kwargs})
        resp = _Response(
            200, {"effect": "allow", "credentials": "Secret exchanged-secret"}
        )
        resp.headers = {}
        return resp

    real_admit = routing_module.admit_session_input

    async def _spy_admit(req, request, credentials):
        admit_calls.append(request.meta)
        return await real_admit(req, request, credentials)

    async def _streaming_wf(inputs=None, messages=None):
        yield {"type": "message", "data": {"text": "resumed ok"}}

    unique_streaming_wf = unique_handler(_streaming_wf)
    inner_app = create_app(forward_user_runs=True)
    route("/agent/v0", app=inner_app, flags={"is_chat": True})(unique_streaming_wf)

    outer_app = create_app(forward_user_runs=True)
    route("/agent/v0", app=outer_app, flags={"is_chat": True})(unique_streaming_wf)

    async def _api_hop(request: httpx.Request) -> httpx.Response:
        forwarded_bodies.append(json.loads(request.content))
        assert request.headers["authorization"] == "ApiKey caller-a"
        assert "x-ag-credentials" not in request.headers
        async with REAL_ASYNC_CLIENT(
            transport=httpx.ASGITransport(app=inner_app),
            base_url="http://services.internal",
        ) as inner_client:
            inner_resp = await asyncio.wait_for(
                inner_client.post(
                    "/agent/v0/invoke",
                    content=request.content,
                    headers={
                        "Authorization": "Secret minted-by-api",
                        "Content-Type": "application/json",
                        "Accept": "text/event-stream",
                        "x-ag-messages-format": "vercel",
                    },
                ),
                timeout=5.0,
            )
            return httpx.Response(
                inner_resp.status_code,
                headers=inner_resp.headers.raw,
                content=inner_resp.content,
            )

    monkeypatch.setattr(
        httpx,
        "AsyncClient",
        lambda **_kwargs: _CombinedHttpClient(
            _exchange_get, [202], interaction_calls, {"tok-1": "exec-1"}
        ),
    )
    monkeypatch.setattr(routing_module, "PlatformConnection", _platform)
    monkeypatch.setattr(routing_module, "admit_session_input", _spy_admit)
    monkeypatch.setattr(
        routing_module,
        "_default_forward_client_factory",
        lambda _url: _ForwardBridgeClient(_api_hop),
    )

    original_messages = _vercel_approval_messages(assistant_id="msg-paused-42")
    with offline_workflow_runtime(monkeypatch):
        async with REAL_ASYNC_CLIENT(
            transport=httpx.ASGITransport(app=outer_app),
            base_url="http://services.outer",
        ) as client:
            resp = await asyncio.wait_for(
                client.post(
                    "/agent/v0/invoke",
                    headers={
                        "X-AG-Credentials": "ApiKey caller-a",
                        "Authorization": "ApiKey caller-b",
                        "Accept": "text/event-stream",
                        "x-ag-messages-format": "vercel",
                    },
                    json={
                        "session_id": "session-1",
                        "on_busy": "queue",
                        "data": {"inputs": {"messages": original_messages}},
                    },
                ),
                timeout=5.0,
            )

    assert resp.status_code == 200
    assert admit_calls == [
        {
            "run_id": "cont-exec-1",
            "control_command_id": "cmd-exec-1",
            "session_turn_id": "turn-start",
        }
    ]
    # Interactions recorded only once (on the outer hop, not repeated on the inner hop),
    # and inner admit_session_input made no HTTP admission call because control_command_id is set.
    assert len(interaction_calls) == 2
    assert all(not c["url"].endswith("/admit") for c in interaction_calls)
    assert len(forwarded_bodies) == 1
    assert forwarded_bodies[0]["meta"] == {
        "run_id": "cont-exec-1",
        "control_command_id": "cmd-exec-1",
        "session_turn_id": "turn-start",
    }
    # Raw Vercel messages were NOT mutated by apply_invoke_prelude on the outer hop.
    assert forwarded_bodies[0]["data"]["inputs"]["messages"] == original_messages

    events = [
        json.loads(line[len("data: ") :])
        for line in resp.text.splitlines()
        if line.startswith("data: ") and line != "data: [DONE]"
    ]
    start_event = next(event for event in events if event.get("type") == "start")
    assert start_event["messageId"] == "msg-paused-42"


@pytest.mark.asyncio
async def test_forwarded_partial_two_gate_approval_sets_inband_answers_recorded_and_succeeds(
    monkeypatch,
):
    monkeypatch.setattr(auth_module, "_AUTH_ENABLED", True)
    monkeypatch.setattr(auth_module, "_CACHE_ENABLED", False)
    monkeypatch.setattr(
        ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "host", "http://agenta.test"
    )
    monkeypatch.setattr(ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "scope_type", None)
    monkeypatch.setattr(ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "scope_id", None)

    interaction_calls = []
    admit_calls = []
    forwarded_bodies = []
    inner_runs = []

    async def _exchange_get(url, **kwargs):
        resp = _Response(
            200, {"effect": "allow", "credentials": "Secret exchanged-secret"}
        )
        resp.headers = {}
        return resp

    waiting = _Response(
        202,
        {
            "interaction": {},
            "command": None,
            "execution": {"id": "exec-1", "state": "awaiting_interactions"},
        },
    )

    real_admit = routing_module.admit_session_input

    async def _spy_admit(req, request, credentials):
        admit_calls.append((request.meta, request.on_busy))
        return await real_admit(req, request, credentials)

    async def _wf(inputs=None):
        inner_runs.append(inputs)
        return {"waiting": True}

    unique_wf = unique_handler(_wf)
    # Direct exchange inner endpoint: default create_app() with forwarding off
    # honoring the inband_answers_recorded marker.
    inner_app = create_app()
    assert inner_app.state.forward_user_runs is False
    route("/agent/v0", app=inner_app)(unique_wf)

    outer_app = create_app(forward_user_runs=True)
    route("/agent/v0", app=outer_app)(unique_wf)

    async def _api_hop(request: httpx.Request) -> httpx.Response:
        forwarded_bodies.append(json.loads(request.content))
        async with REAL_ASYNC_CLIENT(
            transport=httpx.ASGITransport(app=inner_app),
            base_url="http://services.internal",
        ) as inner_client:
            inner_resp = await asyncio.wait_for(
                inner_client.post(
                    "/agent/v0/invoke",
                    content=request.content,
                    headers={
                        "Authorization": "Secret minted-by-api",
                        "Content-Type": "application/json",
                        "Accept": "application/json",
                        "x-ag-messages-format": "vercel",
                    },
                ),
                timeout=5.0,
            )
            return httpx.Response(
                inner_resp.status_code,
                headers=inner_resp.headers.raw,
                content=inner_resp.content,
            )

    monkeypatch.setattr(
        httpx,
        "AsyncClient",
        lambda **_kwargs: _CombinedHttpClient(
            _exchange_get, [waiting], interaction_calls, {"tok-1": "exec-1"}
        ),
    )
    monkeypatch.setattr(routing_module, "PlatformConnection", _platform)
    monkeypatch.setattr(routing_module, "admit_session_input", _spy_admit)
    monkeypatch.setattr(
        routing_module,
        "_default_forward_client_factory",
        lambda _url: _ForwardBridgeClient(_api_hop),
    )

    with offline_workflow_runtime(monkeypatch):
        async with REAL_ASYNC_CLIENT(
            transport=httpx.ASGITransport(app=outer_app),
            base_url="http://services.outer",
        ) as client:
            resp = await asyncio.wait_for(
                client.post(
                    "/agent/v0/invoke",
                    headers={
                        "X-AG-Credentials": "ApiKey caller-a",
                        "Accept": "application/json",
                        "x-ag-messages-format": "vercel",
                    },
                    json={
                        "session_id": "session-1",
                        "on_busy": "queue",
                        "data": {"inputs": {"messages": _vercel_approval_messages()}},
                    },
                ),
                timeout=5.0,
            )

    assert resp.status_code == 200
    assert resp.json()["data"]["outputs"] == {"waiting": True}
    assert len(forwarded_bodies) == 1
    assert forwarded_bodies[0]["meta"] == {"inband_answers_recorded": True}
    assert forwarded_bodies[0]["on_busy"] == "queue"
    # Outer hop recorded once; inner direct-exchange hop skipped recording because of
    # inband_answers_recorded.
    assert len(interaction_calls) == 2
    assert len(_responds(interaction_calls)) == 1
    assert all(not c["url"].endswith("/admit") for c in interaction_calls)
    # Inner hop called admit_session_input with on_busy="queue" and returned None
    # without making any HTTP admission request.
    assert admit_calls == [({"inband_answers_recorded": True}, "queue")]
    assert len(inner_runs) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("meta_mode", ["omitted", "null", "populated"])
@pytest.mark.parametrize("approval_kind", ["partial", "final"])
async def test_forwarded_approvals_handle_omitted_null_and_populated_meta(
    monkeypatch, meta_mode, approval_kind
):
    monkeypatch.setattr(auth_module, "_AUTH_ENABLED", True)
    monkeypatch.setattr(auth_module, "_CACHE_ENABLED", False)
    monkeypatch.setattr(
        ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "host", "http://agenta.test"
    )
    monkeypatch.setattr(ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "scope_type", None)
    monkeypatch.setattr(ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "scope_id", None)

    async def _exchange_get(url, **kwargs):
        resp = _Response(200, {"effect": "allow", "credentials": "Secret ungranted"})
        resp.headers = {}
        return resp

    respond_result = (
        _Response(
            202,
            {
                "interaction": {},
                "command": None,
                "execution": {"id": "exec-1", "state": "awaiting_interactions"},
            },
        )
        if approval_kind == "partial"
        else 202
    )
    interaction_calls = []
    forwarded_bodies = []

    async def _forward_handler(request: httpx.Request) -> httpx.Response:
        forwarded_bodies.append(json.loads(request.content))
        return httpx.Response(200, json={"ok": True})

    monkeypatch.setattr(
        httpx,
        "AsyncClient",
        lambda **_kwargs: _CombinedHttpClient(
            _exchange_get, [respond_result], interaction_calls, {"tok-1": "exec-1"}
        ),
    )
    monkeypatch.setattr(routing_module, "PlatformConnection", _platform)
    monkeypatch.setattr(
        routing_module,
        "_default_forward_client_factory",
        lambda _url: _ForwardBridgeClient(_forward_handler),
    )

    app = create_app(forward_user_runs=True)

    async def _wf(inputs=None):
        return {"ran": True}

    route("/agent/v0", app=app)(unique_handler(_wf))

    original_messages = _vercel_approval_messages()
    payload = {
        "session_id": "session-1",
        "data": {"inputs": {"messages": original_messages}},
    }
    if meta_mode == "null":
        payload["meta"] = None
    elif meta_mode == "populated":
        payload["meta"] = {"trace_tag": "keep-me"}

    async with REAL_ASYNC_CLIENT(
        transport=httpx.ASGITransport(app=app),
        base_url="http://services.test",
    ) as client:
        resp = await asyncio.wait_for(
            client.post(
                "/agent/v0/invoke",
                headers={
                    "X-AG-Credentials": "ApiKey caller-a",
                    "x-ag-messages-format": "vercel",
                },
                json=payload,
            ),
            timeout=5.0,
        )

    assert resp.status_code == 200
    assert len(forwarded_bodies) == 1
    body = forwarded_bodies[0]
    assert body["data"]["inputs"]["messages"] == original_messages
    expected_meta = {"trace_tag": "keep-me"} if meta_mode == "populated" else {}
    if approval_kind == "partial":
        expected_meta["inband_answers_recorded"] = True
    else:
        expected_meta.update(
            {
                "run_id": "cont-exec-1",
                "control_command_id": "cmd-exec-1",
                "session_turn_id": "turn-start",
            }
        )
    assert body["meta"] == expected_meta


@pytest.mark.asyncio
@pytest.mark.parametrize("project_source", ["baggage", "query"])
async def test_forwarded_approval_rejection_forwards_continuation_project_and_workflow(
    monkeypatch, project_source
):
    monkeypatch.setattr(auth_module, "_AUTH_ENABLED", True)
    monkeypatch.setattr(auth_module, "_CACHE_ENABLED", False)
    monkeypatch.setattr(auth_module, "_RUNTIME_KEY", "runtime-key-for-tests")
    monkeypatch.setattr(
        ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "host", "http://agenta.test"
    )
    monkeypatch.setattr(ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "scope_type", None)
    monkeypatch.setattr(ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "scope_id", None)

    project_id = "non-default-project-99"
    workflow_id = "01900000-0000-7000-8000-000000000099"

    exchange_calls = []
    interaction_calls = []
    interaction_client_kwargs = []
    forward_calls = []

    async def _precheck_get(url, **kwargs):
        exchange_calls.append({"url": url, **kwargs})
        resp = _Response(200, {"effect": "allow", "credentials": "Secret ungranted"})
        resp.headers = {}
        return resp

    async def _forward_handler(request: httpx.Request) -> httpx.Response:
        forward_calls.append(request)
        return httpx.Response(200, json={"forwarded": True})

    def _make_client(**kwargs):
        interaction_client_kwargs.append(kwargs)
        return _CombinedHttpClient(
            _precheck_get, [202], interaction_calls, {"tok-1": "exec-1"}
        )

    monkeypatch.setattr(httpx, "AsyncClient", _make_client)
    monkeypatch.setattr(routing_module, "PlatformConnection", _platform)
    monkeypatch.setattr(
        routing_module,
        "_default_forward_client_factory",
        lambda _url: _ForwardBridgeClient(_forward_handler),
    )

    app = create_app(forward_user_runs=True)

    async def _wf(inputs=None):
        return {"ran": True}

    route("/agent/v0", app=app)(unique_handler(_wf))

    original_messages = _vercel_approval_messages(
        assistant_id="msg-paused-reject",
        token="tok-1",
        approved=False,
    )
    headers = {
        "X-AG-Credentials": "ApiKey caller-a",
        "Authorization": "ApiKey caller-b",
        "Cookie": "sAccessToken=cookie-c",
        "x-ag-messages-format": "vercel",
    }
    if project_source == "baggage":
        headers["baggage"] = f"project_id={project_id}"
        invoke_url = "/agent/v0/invoke?project_id=wrong-proj&workspace_id=drop-me"
    else:
        invoke_url = f"/agent/v0/invoke?project_id={project_id}&workspace_id=drop-me"

    async with REAL_ASYNC_CLIENT(
        transport=httpx.ASGITransport(app=app),
        base_url="http://services.test",
    ) as client:
        resp = await asyncio.wait_for(
            client.post(
                invoke_url,
                headers=headers,
                json={
                    "session_id": "session-1",
                    "references": {"workflow": {"id": workflow_id}},
                    "data": {"inputs": {"messages": original_messages}},
                },
            ),
            timeout=5.0,
        )

    assert resp.status_code == 200

    # Pre-check call: selected credential, no runtime key, non-default project & workflow.
    assert len(exchange_calls) == 1
    precheck = exchange_calls[0]
    assert precheck["headers"] == {"Authorization": "ApiKey caller-a"}
    assert "X-Agenta-Runtime-Key" not in precheck["headers"]
    assert precheck["cookies"] is None
    assert precheck["params"]["without_grants"] == "true"
    assert precheck["params"]["action"] == "run_service"
    assert precheck["params"]["project_id"] == project_id
    assert precheck["params"]["workflow_id"] == workflow_id
    assert precheck["params"]["session_id"] == "session-1"

    # Stored answer: approved=False, selected credential, non-default project_id.
    assert len(interaction_calls) == 2
    assert _answered(interaction_calls) == [
        ("id-tok-1", {"approved": False, "tool_call_id": "tc-1"})
    ]
    for call in interaction_calls:
        assert call["headers"]["Authorization"] == "ApiKey caller-a"
        assert call["params"] == {"project_id": project_id}
    assert any(
        kwargs.get("cookies") is None
        for kwargs in interaction_client_kwargs
        if "cookies" in kwargs
    )

    # Forward call: selected credential, continuation meta, non-default project & workflow.
    assert len(forward_calls) == 1
    forwarded = forward_calls[0]
    parts = urlsplit(str(forwarded.url))
    assert (
        f"{parts.scheme}://{parts.netloc}{parts.path}"
        == "http://agenta.test/api/services/invoke/agent/v0/invoke"
    )
    query = parse_qs(parts.query, keep_blank_values=True)
    assert query["project_id"] == [project_id]
    assert query["workflow_id"] == [workflow_id]
    assert query["session_id"] == ["session-1"]
    assert "workspace_id" not in query
    assert forwarded.headers["authorization"] == "ApiKey caller-a"
    assert "x-ag-credentials" not in forwarded.headers
    assert "cookie" not in forwarded.headers
    assert "x-agenta-runtime-key" not in forwarded.headers

    forwarded_body = json.loads(forwarded.content)
    assert forwarded_body["meta"] == {
        "run_id": "cont-exec-1",
        "control_command_id": "cmd-exec-1",
        "session_turn_id": "turn-start",
    }
    assert forwarded_body["data"]["inputs"]["messages"] == original_messages


@pytest.mark.asyncio
async def test_forwarded_approval_with_cookie_only_reuses_same_cookie_across_all_hops(
    monkeypatch,
):
    monkeypatch.setattr(auth_module, "_AUTH_ENABLED", True)
    monkeypatch.setattr(auth_module, "_CACHE_ENABLED", False)
    monkeypatch.setattr(auth_module, "_RUNTIME_KEY", "runtime-key-for-tests")
    monkeypatch.setattr(
        ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "host", "http://agenta.test"
    )
    monkeypatch.setattr(ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "scope_type", None)
    monkeypatch.setattr(ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "scope_id", None)

    exchange_calls = []
    interaction_calls = []
    interaction_client_kwargs = []
    forward_calls = []

    async def _precheck_get(url, **kwargs):
        exchange_calls.append({"url": url, **kwargs})
        resp = _Response(200, {"effect": "allow", "credentials": "Secret ungranted"})
        resp.headers = {}
        return resp

    async def _forward_handler(request: httpx.Request) -> httpx.Response:
        forward_calls.append(request)
        return httpx.Response(200, json={"forwarded": True})

    def _make_client(**kwargs):
        interaction_client_kwargs.append(kwargs)
        return _CombinedHttpClient(
            _precheck_get, [202], interaction_calls, {"tok-1": "exec-1"}
        )

    monkeypatch.setattr(httpx, "AsyncClient", _make_client)
    monkeypatch.setattr(routing_module, "PlatformConnection", _platform)
    monkeypatch.setattr(
        routing_module,
        "_default_forward_client_factory",
        lambda _url: _ForwardBridgeClient(_forward_handler),
    )

    app = create_app(forward_user_runs=True)

    async def _wf(inputs=None):
        return {"ran": True}

    route("/agent/v0", app=app)(unique_handler(_wf))

    original_messages = _vercel_approval_messages(
        assistant_id="msg-cookie-1",
        token="tok-1",
        approved=True,
    )
    async with REAL_ASYNC_CLIENT(
        transport=httpx.ASGITransport(app=app),
        base_url="http://services.test",
    ) as client:
        resp = await asyncio.wait_for(
            client.post(
                "/agent/v0/invoke?project_id=proj-cookie",
                headers={
                    "Cookie": "sAccessToken=cookie-only; other=drop-me",
                    "x-ag-messages-format": "vercel",
                },
                json={
                    "session_id": "session-1",
                    "data": {"inputs": {"messages": original_messages}},
                },
            ),
            timeout=5.0,
        )

    assert resp.status_code == 200

    # Pre-check carries only the sAccessToken cookie, no Authorization or runtime key.
    assert len(exchange_calls) == 1
    precheck = exchange_calls[0]
    assert precheck["headers"] is None
    assert precheck["cookies"] == {"sAccessToken": "cookie-only"}
    assert precheck["params"]["without_grants"] == "true"
    assert precheck["params"]["action"] == "run_service"
    assert precheck["params"]["project_id"] == "proj-cookie"

    # Interactions query and respond carry the same sAccessToken cookie and no Authorization.
    assert len(interaction_calls) == 2
    assert interaction_calls[0]["url"].endswith("/sessions/interactions/query")
    assert interaction_calls[1]["url"].endswith(
        "/sessions/interactions/id-tok-1/respond"
    )
    for call in interaction_calls:
        assert "Authorization" not in call["headers"]
        assert call["params"] == {"project_id": "proj-cookie"}
    cookie_kwargs = [
        kwargs["cookies"] for kwargs in interaction_client_kwargs if "cookies" in kwargs
    ]
    assert cookie_kwargs == [{"sAccessToken": "cookie-only"}]

    # Forwarded call carries only Cookie: sAccessToken=cookie-only and the continuation meta.
    assert len(forward_calls) == 1
    forwarded = forward_calls[0]
    assert "authorization" not in forwarded.headers
    assert "x-ag-credentials" not in forwarded.headers
    assert "x-agenta-runtime-key" not in forwarded.headers
    assert forwarded.headers["cookie"] == "sAccessToken=cookie-only"
    forwarded_body = json.loads(forwarded.content)
    assert forwarded_body["meta"] == {
        "run_id": "cont-exec-1",
        "control_command_id": "cmd-exec-1",
        "session_turn_id": "turn-start",
    }
    assert forwarded_body["data"]["inputs"]["messages"] == original_messages
