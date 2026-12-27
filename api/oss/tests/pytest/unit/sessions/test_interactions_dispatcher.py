"""Unit tests for InteractionsDispatcher — blocking and detached dispatch paths,
plus the M2 approval-answer composition (records replay -> runner-visible envelope)."""

from types import SimpleNamespace
from uuid import uuid4

from unittest.mock import AsyncMock, MagicMock

import pytest

from oss.tests.pytest.utils.principals import any_approval, make_envelope

from oss.src.apis.fastapi.sessions.models import SessionInteractionCreateRequest
from oss.src.core.sessions.interactions.dtos import SessionInteractionKind
from oss.src.core.sessions.records.dtos import SessionRecord

from oss.src.tasks.asyncio.sessions.interactions_dispatcher import (
    InteractionsDispatcher,
    build_wire_messages,
    compose_approval_messages,
    compose_approval_messages_many,
    resolve_gated_tool_call_id,
)
from oss.tests.pytest.utils.sharing import NoopRunAdmission


def _make_interaction(
    *,
    with_refs=True,
    kind=SessionInteractionKind.user_input,
    request=None,
    parameters=None,
):
    from oss.src.core.sessions.interactions.dtos import (
        SessionInteraction,
        SessionInteractionData,
        SessionInteractionStatus,
    )
    from oss.src.core.shared.dtos import Reference

    refs = {"workflow": Reference(slug="wf-1")} if with_refs else None
    return SessionInteraction(
        run_envelope=make_envelope(),
        id=uuid4(),
        project_id=uuid4(),
        session_id="sess-test-1",
        token="tok-abc",
        kind=kind,
        status=SessionInteractionStatus.pending,
        data=SessionInteractionData(
            references=refs,
            selector=None,
            request=request,
            parameters=parameters,
        ),
    )


def _record(project_id, *, source="agent", rtype, attributes, index=0):
    return SessionRecord(
        record_id=uuid4(),
        session_id="sess-test-1",
        project_id=project_id,
        record_index=index,
        record_type=rtype,
        record_source=source,
        attributes=attributes,
    )


def _approval_records(project_id, *, token="tok-abc", tool_call_id="tc-1"):
    """A one-turn approval transcript: user prompt, gated tool call, pending gate."""
    return [
        _record(
            project_id,
            source="user",
            rtype="message",
            attributes={"type": "message", "text": "run the migration"},
            index=0,
        ),
        _record(
            project_id,
            rtype="tool_call",
            attributes={
                "type": "tool_call",
                "id": tool_call_id,
                "name": "bash",
                "input": {"command": "alembic upgrade head"},
            },
            index=1,
        ),
        _record(
            project_id,
            rtype="interaction_request",
            attributes={
                "type": "interaction_request",
                "id": token,
                "kind": "user_approval",
                "payload": {
                    "toolCallId": tool_call_id,
                    "toolCall": {
                        "toolCallId": tool_call_id,
                        "resolvedName": "bash",
                        "rawInput": {"command": "alembic upgrade head"},
                    },
                },
            },
            index=2,
        ),
    ]


def _dispatcher_with(interaction, records, dispatch_fn):
    interactions_service = MagicMock()
    interactions_service.fetch_interaction = AsyncMock(return_value=interaction)
    records_service = MagicMock()
    records_service.get_records = AsyncMock(return_value=records)
    records_service.append_many = AsyncMock(return_value=[])
    return InteractionsDispatcher(
        run_admission=NoopRunAdmission(),
        workflows_service=MagicMock(),
        interactions_service=interactions_service,
        records_service=records_service,
        dispatch_fn=dispatch_fn,
    )


def test_create_request_accepts_omitted_workflow_references():
    request = SessionInteractionCreateRequest(
        session_id="sess-no-refs",
        turn_id="turn-no-refs",
        token="token-no-refs",
        kind=SessionInteractionKind.user_approval,
        data={"request": {"tool": "bash", "args": {"command": "pwd"}}},
    )

    assert request.data is not None
    assert request.data.references is None


async def test_respond_fallback_calls_invoke_when_no_dispatch_fn():
    interaction = _make_interaction()
    project_id = uuid4()
    user_id = uuid4()

    interactions_service = MagicMock()
    interactions_service.fetch_interaction = AsyncMock(return_value=interaction)

    workflows_service = MagicMock()
    workflows_service.invoke_workflow = AsyncMock(return_value=SimpleNamespace())

    worker = InteractionsDispatcher(
        run_admission=NoopRunAdmission(),
        workflows_service=workflows_service,
        interactions_service=interactions_service,
    )

    await worker.respond(
        project_id=project_id,
        user_id=user_id,
        interaction_id=interaction.id,
        answer={"reply": "yes"},
        approved_by=any_approval(),
    )

    workflows_service.invoke_workflow.assert_awaited_once()
    invoke_kwargs = workflows_service.invoke_workflow.await_args.kwargs
    assert invoke_kwargs["project_id"] == project_id
    assert invoke_kwargs["user_id"] == user_id


async def test_respond_without_references_builds_a_safe_reference_less_request():
    interaction = _make_interaction(with_refs=False)
    project_id = uuid4()
    user_id = uuid4()

    interactions_service = MagicMock()
    interactions_service.fetch_interaction = AsyncMock(return_value=interaction)

    workflows_service = MagicMock()
    workflows_service.invoke_workflow = AsyncMock(return_value=SimpleNamespace())

    worker = InteractionsDispatcher(
        run_admission=NoopRunAdmission(),
        workflows_service=workflows_service,
        interactions_service=interactions_service,
    )

    await worker.respond(
        project_id=project_id,
        user_id=user_id,
        interaction_id=interaction.id,
        answer={"approved": True},
        approved_by=any_approval(),
    )

    workflows_service.invoke_workflow.assert_awaited_once()
    invoke_request = workflows_service.invoke_workflow.await_args.kwargs["request"]
    assert invoke_request.references is None
    assert invoke_request.session_id == interaction.session_id


async def test_respond_detached_calls_dispatch_fn_not_invoke():
    interaction = _make_interaction()
    project_id = uuid4()
    user_id = uuid4()

    interactions_service = MagicMock()
    interactions_service.fetch_interaction = AsyncMock(return_value=interaction)

    workflows_service = MagicMock()
    workflows_service.invoke_workflow = AsyncMock()

    dispatch_fn = AsyncMock(return_value="run-xyz")

    worker = InteractionsDispatcher(
        run_admission=NoopRunAdmission(),
        workflows_service=workflows_service,
        interactions_service=interactions_service,
        dispatch_fn=dispatch_fn,
    )

    await worker.respond(
        project_id=project_id,
        user_id=user_id,
        interaction_id=interaction.id,
        answer={"reply": "yes"},
        approved_by=any_approval(),
    )

    dispatch_fn.assert_awaited_once()
    dispatch_kwargs = dispatch_fn.await_args.kwargs
    assert dispatch_kwargs["project_id"] == project_id
    assert dispatch_kwargs["user_id"] == user_id
    assert dispatch_kwargs["request"] is not None

    # blocking path must NOT be called
    workflows_service.invoke_workflow.assert_not_awaited()


# ---------------------------------------------------------------------------
# M2: approval answers compose the runner-visible resume conversation
# ---------------------------------------------------------------------------


def test_parallel_approval_answers_share_one_resume_conversation():
    project_id = uuid4()
    first = _make_interaction(
        kind=SessionInteractionKind.user_approval,
        request={"tool": "bash", "tool_call_id": "tc-1"},
    )
    second = _make_interaction(
        kind=SessionInteractionKind.user_approval,
        request={"tool": "write_file", "tool_call_id": "tc-2"},
    )
    second = second.model_copy(update={"token": "tok-def"})
    records = [
        *_approval_records(project_id),
        *_approval_records(project_id, token="tok-def", tool_call_id="tc-2")[1:],
    ]

    messages = compose_approval_messages_many(
        records,
        [(first, {"approved": True}), (second, {"approved": False})],
    )

    results = [
        block
        for message in messages
        if isinstance(message.get("content"), list)
        for block in message["content"]
        if block.get("type") == "tool_result"
        and isinstance(block.get("output"), dict)
        and block["output"].get("interactionToken") in {"tok-abc", "tok-def"}
    ]
    assert [(item["toolCallId"], item["output"]["approved"]) for item in results] == [
        ("tc-1", True),
        ("tc-2", False),
    ]


async def test_approval_respond_composes_resume_messages_from_records():
    """The dispatched inputs must be a replayable conversation ending in the
    {approved, interactionToken} tool_result the runner's decision map reads,
    bound to the gated toolCallId — and must never carry data.parameters (the
    resolver hydrates config from references server-side only when absent)."""
    project_id = uuid4()
    interaction = _make_interaction(kind=SessionInteractionKind.user_approval)
    records = _approval_records(project_id)
    dispatch_fn = AsyncMock()
    dispatcher = _dispatcher_with(interaction, records, dispatch_fn)

    await dispatcher.respond(
        project_id=project_id,
        user_id=uuid4(),
        interaction_id=interaction.id,
        answer={"approved": True},
        approved_by=any_approval(),
    )

    request = dispatch_fn.await_args.kwargs["request"]
    assert request.session_id == "sess-test-1"
    assert request.data.parameters is None
    messages = request.data.inputs["messages"]

    assert messages[0] == {"role": "user", "content": "run the migration"}
    assert messages[1]["role"] == "assistant"
    blocks = messages[1]["content"]
    assert blocks[0] == {
        "type": "tool_call",
        "toolCallId": "tc-1",
        "toolName": "bash",
        "input": {"command": "alembic upgrade head"},
    }
    # The envelope: exactly what storedApprovalDecisionOf (responder.ts) parses, plus the
    # toolName the cold replay needs to name the call in its resume nudge.
    assert blocks[-1] == {
        "type": "tool_result",
        "toolCallId": "tc-1",
        "toolName": "bash",
        "output": {"approved": True, "interactionToken": "tok-abc"},
    }
    # No extra user message was introduced (prompt count parity for warm resume).
    assert sum(1 for m in messages if m["role"] == "user") == 1


async def test_denial_with_message_appends_a_trailing_user_note():
    project_id = uuid4()
    interaction = _make_interaction(kind=SessionInteractionKind.user_approval)
    dispatch_fn = AsyncMock()
    dispatcher = _dispatcher_with(
        interaction, _approval_records(project_id), dispatch_fn
    )

    await dispatcher.respond(
        project_id=project_id,
        user_id=uuid4(),
        interaction_id=interaction.id,
        answer={"approved": False, "message": "use --dry-run instead"},
        approved_by=any_approval(),
    )

    messages = dispatch_fn.await_args.kwargs["request"].data.inputs["messages"]
    envelope = messages[-2]["content"][-1]
    assert envelope["output"] == {"approved": False, "interactionToken": "tok-abc"}
    assert messages[-1] == {"role": "user", "content": "use --dry-run instead"}


async def test_approval_respond_without_records_synthesizes_the_anchor():
    """No durable records (minimal composition, ingest failure): the dispatcher must still
    emit a tool_call block sharing the envelope's id so the runner's call-shape index can
    bind the decision to name+args on cold replay."""
    project_id = uuid4()
    interaction = _make_interaction(
        kind=SessionInteractionKind.user_approval,
        request={"tool": "bash", "args": {"command": "rm -rf ./build"}},
    )
    dispatch_fn = AsyncMock()
    dispatcher = _dispatcher_with(interaction, [], dispatch_fn)

    await dispatcher.respond(
        project_id=project_id,
        user_id=uuid4(),
        interaction_id=interaction.id,
        answer={"approved": True},
        approved_by=any_approval(),
    )

    messages = dispatch_fn.await_args.kwargs["request"].data.inputs["messages"]
    assert len(messages) == 1
    blocks = messages[0]["content"]
    assert blocks[0] == {
        "type": "tool_call",
        "toolCallId": "tok-abc",
        "toolName": "bash",
        "input": {"command": "rm -rf ./build"},
    }
    assert blocks[1]["output"] == {"approved": True, "interactionToken": "tok-abc"}
    assert blocks[1]["toolName"] == "bash"


async def test_replayed_tool_results_carry_the_call_s_tool_name():
    """A tool_result record stores only the call id. The runner's cold replay renders results as
    "[<toolName> returned: ...]" and matches approval nudges by name, so the name must be carried
    forward from the tool_call — otherwise every replayed result is an anonymous "tool" and the
    resume nudge tells the model to call something that does not exist.
    """
    project_id = uuid4()
    records = _approval_records(project_id) + [
        _record(
            project_id,
            rtype="tool_result",
            attributes={"type": "tool_result", "id": "tc-1", "output": "ok"},
            index=3,
        ),
    ]

    messages = build_wire_messages(records)

    blocks = messages[1]["content"]
    result = next(block for block in blocks if block["type"] == "tool_result")
    assert result["toolName"] == "bash"
    assert result["output"] == "ok"


async def test_explicit_tool_call_id_wins_over_the_records_lookup():
    project_id = uuid4()
    interaction = _make_interaction(kind=SessionInteractionKind.user_approval)
    dispatch_fn = AsyncMock()
    dispatcher = _dispatcher_with(
        interaction, _approval_records(project_id), dispatch_fn
    )

    await dispatcher.respond(
        project_id=project_id,
        user_id=uuid4(),
        interaction_id=interaction.id,
        answer={"approved": True, "tool_call_id": "tc-9"},
        approved_by=any_approval(),
    )

    messages = dispatch_fn.await_args.kwargs["request"].data.inputs["messages"]
    envelope = messages[-1]["content"][-1]
    assert envelope["toolCallId"] == "tc-9"
    # tc-9 has no tool_call record, so the anchor was synthesized for it.
    assert any(
        block.get("type") == "tool_call" and block.get("toolCallId") == "tc-9"
        for message in messages
        if isinstance(message["content"], list)
        for block in message["content"]
    )


async def test_non_approval_answers_still_pass_through_unchanged():
    project_id = uuid4()
    interaction = _make_interaction(kind=SessionInteractionKind.user_input)
    dispatch_fn = AsyncMock()
    dispatcher = _dispatcher_with(
        interaction, _approval_records(project_id), dispatch_fn
    )

    await dispatcher.respond(
        project_id=project_id,
        user_id=uuid4(),
        interaction_id=interaction.id,
        answer={"reply": "yes"},
        approved_by=any_approval(),
    )

    assert dispatch_fn.await_args.kwargs["request"].data.inputs == {"reply": "yes"}


async def test_approval_answer_without_a_boolean_verdict_passes_through():
    project_id = uuid4()
    interaction = _make_interaction(kind=SessionInteractionKind.user_approval)
    dispatch_fn = AsyncMock()
    dispatcher = _dispatcher_with(
        interaction, _approval_records(project_id), dispatch_fn
    )

    await dispatcher.respond(
        project_id=project_id,
        user_id=uuid4(),
        interaction_id=interaction.id,
        answer={"approved": "yep"},
        approved_by=any_approval(),
    )

    assert dispatch_fn.await_args.kwargs["request"].data.inputs == {"approved": "yep"}


# ---------------------------------------------------------------------------
# The effective turn config on the row is replayed inline (effective-turn-config plan, T5-T7)
# ---------------------------------------------------------------------------

_EFFECTIVE_PARAMETERS = {
    "agent": {
        "instructions": "Draft config, committed nowhere.",
        "llm": {"model": "anthropic/claude-sonnet-4-5"},
        "tools": [{"name": "Bash"}],
        "runner": {"permissions": {"default": "allow_reads"}},
    }
}


def test_interaction_data_declares_parameters():
    """The DTO must DECLARE the field or it is dropped twice over.

    ``SessionInteractionData`` is a closed pydantic model with the default
    ``extra="ignore"``, and the postgres mapping round-trips through it on write
    (``model_dump``) and on read (``model_validate``) even though ``data`` is a schemaless
    ``json`` column. An undeclared key written by the runner would vanish on ingest and again
    on read-back, with no error anywhere.
    """
    from oss.src.core.sessions.interactions.dtos import SessionInteractionData

    raw = {
        "request": {"tool": "Bash", "args": {"command": "echo hi"}},
        "parameters": _EFFECTIVE_PARAMETERS,
    }
    parsed = SessionInteractionData.model_validate(raw)
    assert parsed.parameters == _EFFECTIVE_PARAMETERS

    dumped = parsed.model_dump(mode="json", exclude_none=True)
    assert dumped["parameters"] == _EFFECTIVE_PARAMETERS
    assert SessionInteractionData.model_validate(dumped).parameters == (
        _EFFECTIVE_PARAMETERS
    )


def test_postgres_mapping_round_trips_the_stamped_config():
    """create -> row -> read-back through the REAL postgres mappings (both are pure).

    This is the ingest path the runner actually hits: the create mapping dumps the DTO into
    the ``json`` column and the read mapping validates it back. Either direction silently
    drops an undeclared key, which is what makes this the guard for the ``extra="ignore"``
    trap rather than the DTO test above.
    """
    from oss.src.core.sessions.interactions.dtos import (
        SessionInteractionCreate,
        SessionInteractionData,
        SessionInteractionKind as Kind,
    )
    from oss.src.dbs.postgres.sessions.interactions.mappings import (
        map_interaction_dbe_to_dto,
        map_interaction_dto_to_dbe_create,
    )

    project_id = uuid4()
    dbe = map_interaction_dto_to_dbe_create(
        project_id=project_id,
        user_id=uuid4(),
        interaction=SessionInteractionCreate(
            project_id=project_id,
            session_id="sess-test-1",
            turn_id="turn-1",
            token="tok-abc",
            kind=Kind.user_approval,
            data=SessionInteractionData(
                request={"tool": "Bash", "args": {"command": "echo hi"}},
                parameters=_EFFECTIVE_PARAMETERS,
            ),
        ),
    )
    assert dbe.data["parameters"] == _EFFECTIVE_PARAMETERS

    dbe.id = uuid4()
    dbe.created_at = dbe.updated_at = None
    dbe.deleted_at = dbe.updated_by_id = dbe.deleted_by_id = None
    read_back = map_interaction_dbe_to_dto(dbe)
    assert read_back.data.parameters == _EFFECTIVE_PARAMETERS
    # `request` reads back as the typed SessionInteractionRequest, not a bare dict.
    assert read_back.data.request.tool == "Bash"
    assert read_back.data.request.args == {"command": "echo hi"}


def test_interaction_data_omits_parameters_when_unstamped():
    # A legacy row (and any turn whose config was too large or unsafe to stamp) must serialize
    # to exactly the shape it had before this field existed.
    from oss.src.core.sessions.interactions.dtos import SessionInteractionData

    dumped = SessionInteractionData.model_validate(
        {"request": {"tool": "Bash", "args": None}}
    ).model_dump(mode="json", exclude_none=True)
    assert "parameters" not in dumped


async def test_respond_sends_the_stamped_config_inline_with_references():
    """Parameters present -> inline on the invoke, references still sent.

    Inline parameters are exactly what suppresses hydration in the SDK resolver
    (``_caller_supplied_configuration``), so the resumed run continues under the gated turn's
    own config instead of the referenced variant's HEAD revision.
    """
    project_id = uuid4()
    interaction = _make_interaction(
        kind=SessionInteractionKind.user_approval,
        parameters=_EFFECTIVE_PARAMETERS,
    )
    dispatch_fn = AsyncMock()
    dispatcher = _dispatcher_with(
        interaction, _approval_records(project_id), dispatch_fn
    )

    await dispatcher.respond(
        project_id=project_id,
        user_id=uuid4(),
        interaction_id=interaction.id,
        answer={"approved": True},
        approved_by=any_approval(),
    )

    request = dispatch_fn.await_args.kwargs["request"]
    assert request.data.parameters == _EFFECTIVE_PARAMETERS
    # References still ride along: attribution, plus the hydration fallback if the inline
    # config is ever dropped upstream.
    assert request.references["workflow"].slug == "wf-1"
    assert request.session_id == "sess-test-1"
    # The composed resume conversation is untouched by the config replay.
    assert request.data.inputs["messages"][0] == {
        "role": "user",
        "content": "run the migration",
    }


async def test_respond_on_a_pre_change_row_stays_references_only():
    # Backward compatibility: a row written before the runner stamped configs must produce the
    # byte-identical body this dispatcher has always sent, so it hydrates as it does today.
    project_id = uuid4()
    interaction = _make_interaction(kind=SessionInteractionKind.user_approval)
    dispatch_fn = AsyncMock()
    dispatcher = _dispatcher_with(
        interaction, _approval_records(project_id), dispatch_fn
    )

    await dispatcher.respond(
        project_id=project_id,
        user_id=uuid4(),
        interaction_id=interaction.id,
        answer={"approved": True},
        approved_by=any_approval(),
    )

    request = dispatch_fn.await_args.kwargs["request"]
    assert request.data.parameters is None
    assert request.data.model_dump(exclude_none=True).keys() == {"inputs"}
    assert request.references["workflow"].slug == "wf-1"


async def test_respond_passes_the_stamped_config_on_the_blocking_path_too():
    # The non-detached path (no dispatch_fn) builds the same request object.
    interaction = _make_interaction(
        kind=SessionInteractionKind.user_approval,
        parameters=_EFFECTIVE_PARAMETERS,
    )

    interactions_service = MagicMock()
    interactions_service.fetch_interaction = AsyncMock(return_value=interaction)
    workflows_service = MagicMock()
    workflows_service.invoke_workflow = AsyncMock(return_value=SimpleNamespace())

    dispatcher = InteractionsDispatcher(
        run_admission=NoopRunAdmission(),
        workflows_service=workflows_service,
        interactions_service=interactions_service,
    )

    await dispatcher.respond(
        project_id=uuid4(),
        user_id=uuid4(),
        interaction_id=interaction.id,
        answer={"approved": True},
        approved_by=any_approval(),
    )

    request = workflows_service.invoke_workflow.await_args.kwargs["request"]
    assert request.data.parameters == _EFFECTIVE_PARAMETERS


async def test_the_stored_call_id_anchors_the_envelope_when_records_are_missing():
    """Warm-resume matching is strict on `toolCallId`. With no records to replay, falling
    straight through to the token misses the parked gate and degrades an answerable turn to a
    cold replay -- even though the row has carried the harness call id since gate creation."""
    project_id = uuid4()
    interaction = _make_interaction(
        kind=SessionInteractionKind.user_approval,
        request={
            "tool": "bash",
            "args": {"command": "rm -rf ./build"},
            "tool_call_id": "toolu_stored_1",
        },
    )
    dispatch_fn = AsyncMock()
    dispatcher = _dispatcher_with(interaction, [], dispatch_fn)

    await dispatcher.respond(
        project_id=project_id,
        user_id=uuid4(),
        interaction_id=interaction.id,
        answer={"approved": True},
        approved_by=any_approval(),
    )

    blocks = dispatch_fn.await_args.kwargs["request"].data.inputs["messages"][0][
        "content"
    ]
    assert blocks[0]["toolCallId"] == "toolu_stored_1", (
        "the token is the last resort, not the second one"
    )
    assert blocks[-1]["toolCallId"] == "toolu_stored_1"


async def test_an_explicit_client_id_still_outranks_the_stored_one():
    project_id = uuid4()
    interaction = _make_interaction(
        kind=SessionInteractionKind.user_approval,
        request={"tool": "bash", "args": {}, "tool_call_id": "toolu_stored_1"},
    )
    dispatch_fn = AsyncMock()
    dispatcher = _dispatcher_with(interaction, [], dispatch_fn)

    await dispatcher.respond(
        project_id=project_id,
        user_id=uuid4(),
        interaction_id=interaction.id,
        answer={"approved": True, "tool_call_id": "toolu_from_client"},
        approved_by=any_approval(),
    )

    blocks = dispatch_fn.await_args.kwargs["request"].data.inputs["messages"][0][
        "content"
    ]
    assert blocks[0]["toolCallId"] == "toolu_from_client"


def test_a_client_id_equal_to_the_token_resolves_to_the_harness_call():
    """The app answers with the approval id it rendered, which is the interaction token. Binding
    to it would add a tool call the harness never made and evict the warm-parked sandbox."""
    project_id = uuid4()
    interaction = _make_interaction(
        kind=SessionInteractionKind.user_approval,
        request={"tool": "bash", "args": {}, "tool_call_id": "toolu_stored_1"},
    )
    answer = {"approved": True, "tool_call_id": "tok-abc"}

    assert (
        resolve_gated_tool_call_id(_approval_records(project_id), interaction, answer)
        == "tc-1"
    )
    assert resolve_gated_tool_call_id([], interaction, answer) == "toolu_stored_1"


def test_a_harness_id_from_the_client_still_wins():
    project_id = uuid4()
    interaction = _make_interaction(
        kind=SessionInteractionKind.user_approval,
        request={"tool": "bash", "args": {}, "tool_call_id": "toolu_stored_1"},
    )

    assert (
        resolve_gated_tool_call_id(
            _approval_records(project_id),
            interaction,
            {"approved": True, "tool_call_id": "toolu_from_client"},
        )
        == "toolu_from_client"
    )


def test_a_token_that_is_the_harness_id_still_resolves_to_it():
    """The runner falls back to the tool-call id as the token when the harness gives no
    permission id, and relay-minted gates use one id for both."""
    project_id = uuid4()
    interaction = _make_interaction(
        kind=SessionInteractionKind.user_approval,
        request={"tool": "bash", "args": {}, "tool_call_id": "tc-1"},
    ).model_copy(update={"token": "tc-1"})
    answer = {"approved": True, "tool_call_id": "tc-1"}

    records = _approval_records(project_id, token="tc-1", tool_call_id="tc-1")
    assert resolve_gated_tool_call_id(records, interaction, answer) == "tc-1"
    assert resolve_gated_tool_call_id([], interaction, answer) == "tc-1"


def test_a_token_answer_composes_one_call_and_keys_the_answer_by_the_harness_id():
    project_id = uuid4()
    interaction = _make_interaction(
        kind=SessionInteractionKind.user_approval,
        request={"tool": "bash", "args": {}, "tool_call_id": "tc-1"},
    )

    messages = compose_approval_messages(
        _approval_records(project_id),
        interaction,
        {"approved": True, "tool_call_id": "tok-abc"},
    )

    blocks = [
        block
        for message in messages
        if isinstance(message.get("content"), list)
        for block in message["content"]
    ]
    calls = [block for block in blocks if block.get("type") == "tool_call"]
    results = [block for block in blocks if block.get("type") == "tool_result"]
    assert [call["toolCallId"] for call in calls] == ["tc-1"]
    assert results == [
        {
            "type": "tool_result",
            "toolCallId": "tc-1",
            "toolName": "bash",
            "output": {"approved": True, "interactionToken": "tok-abc"},
        }
    ]


def test_user_records_replay_their_attachments():
    """A detached approval reconstructs the model's context. Dropping the files off a user turn
    hands the agent a different conversation than the one the human approved against, and an
    attachment-only turn vanishes entirely."""
    project_id = uuid4()
    records = [
        _record(
            project_id,
            source="user",
            rtype="message",
            attributes={
                "type": "message",
                "text": "review this",
                "attachments": [
                    {
                        "attachmentId": "att-1",
                        "filename": "spec.pdf",
                        "mediaType": "application/pdf",
                        "size": 12,
                    }
                ],
            },
        ),
    ]

    messages = build_wire_messages(records)

    assert messages == [
        {
            "role": "user",
            "content": [
                {
                    "type": "attachment",
                    "attachmentId": "att-1",
                    "filename": "spec.pdf",
                    "mimeType": "application/pdf",
                    "size": 12,
                },
                {"type": "text", "text": "review this"},
            ],
        }
    ]


def test_an_attachment_only_user_record_still_replays():
    project_id = uuid4()
    records = [
        _record(
            project_id,
            source="user",
            rtype="message",
            attributes={
                "type": "message",
                "attachments": [{"attachmentId": "att-1"}],
            },
        ),
    ]

    assert build_wire_messages(records) == [
        {
            "role": "user",
            "content": [
                {"type": "attachment", "attachmentId": "att-1"},
                {"type": "text", "text": ""},
            ],
        }
    ]


def test_a_user_record_with_neither_text_nor_attachments_is_skipped():
    project_id = uuid4()
    records = [
        _record(
            project_id, source="user", rtype="message", attributes={"type": "message"}
        ),
    ]

    assert build_wire_messages(records) == []


# ---------------------------------------------------------------------------
# The resume's reference fallback.
#
# A resume is a server-side invoke, and the invoke resolves its service URL from the request's
# references. A gate row with no `data.references` produced a request with none, so
# `WorkflowsService._prepare_invoke` returned no URL and every redelivery failed with
# "Workflow revision has no runnable service URL." The same identity is recorded on the
# session's turn and stream rows, so the resume reads it from there.
# ---------------------------------------------------------------------------


def _session_turn(project_id, *, references, session_id="sess-test-1"):
    from agenta.sdk.agents.dtos import HarnessKind
    from oss.src.core.sessions.turns.dtos import SessionTurn

    return SessionTurn(
        id=uuid4(),
        project_id=project_id,
        session_id=session_id,
        turn_id=uuid4(),
        stream_id=uuid4(),
        turn_index=0,
        harness_kind=HarnessKind.PI,
        references=references,
    )


def _session_stream(project_id, *, references, session_id="sess-test-1"):
    from oss.src.core.sessions.streams.dtos import SessionStream

    return SessionStream(
        id=uuid4(),
        project_id=project_id,
        session_id=session_id,
        references=references,
    )


def _turns_service(turns):
    service = MagicMock()
    service.query_turns = AsyncMock(return_value=turns)
    return service


def _streams_service(stream):
    service = MagicMock()
    service.fetch_header = AsyncMock(return_value=stream)
    return service


async def test_resume_falls_back_to_the_turn_references_when_the_gate_row_has_none():
    from oss.src.core.sessions.types import SessionReference

    interaction = _make_interaction(with_refs=False)
    project_id = uuid4()

    interactions_service = MagicMock()
    interactions_service.fetch_interaction = AsyncMock(return_value=interaction)

    workflows_service = MagicMock()
    workflows_service.invoke_workflow = AsyncMock(return_value=SimpleNamespace())

    turns_service = _turns_service(
        [
            _session_turn(
                project_id,
                references=[
                    SessionReference(key="workflow", id=uuid4(), slug="wf-1"),
                    SessionReference(
                        key="workflow_variant", id=uuid4(), slug="wf-1.default"
                    ),
                ],
            ),
        ]
    )

    worker = InteractionsDispatcher(
        run_admission=NoopRunAdmission(),
        workflows_service=workflows_service,
        interactions_service=interactions_service,
        turns_service=turns_service,
    )

    await worker.respond(
        project_id=project_id,
        user_id=uuid4(),
        interaction_id=interaction.id,
        answer={"approved": True},
        approved_by=any_approval(),
    )

    invoke_request = workflows_service.invoke_workflow.await_args.kwargs["request"]
    assert set(invoke_request.references or {}) == {"workflow", "workflow_variant"}
    assert invoke_request.references["workflow"].slug == "wf-1"
    # `key` names the family in the stored list; it is not a field of a wire Reference.
    assert not hasattr(invoke_request.references["workflow"], "key")
    turn_query = turns_service.query_turns.await_args.kwargs
    assert turn_query["query"].session_id == interaction.session_id
    assert turn_query["windowing"].limit == 1


async def test_resume_falls_back_to_the_stream_references_when_no_turn_carries_any():
    from oss.src.core.sessions.types import SessionReference

    interaction = _make_interaction(with_refs=False)
    project_id = uuid4()

    interactions_service = MagicMock()
    interactions_service.fetch_interaction = AsyncMock(return_value=interaction)

    workflows_service = MagicMock()
    workflows_service.invoke_workflow = AsyncMock(return_value=SimpleNamespace())

    worker = InteractionsDispatcher(
        run_admission=NoopRunAdmission(),
        workflows_service=workflows_service,
        interactions_service=interactions_service,
        turns_service=_turns_service([_session_turn(project_id, references=None)]),
        streams_service=_streams_service(
            _session_stream(
                project_id,
                references=[SessionReference(key="workflow", id=uuid4(), slug="wf-2")],
            )
        ),
    )

    await worker.respond(
        project_id=project_id,
        user_id=uuid4(),
        interaction_id=interaction.id,
        answer={"approved": True},
        approved_by=any_approval(),
    )

    invoke_request = workflows_service.invoke_workflow.await_args.kwargs["request"]
    assert set(invoke_request.references) == {"workflow"}
    assert invoke_request.references["workflow"].slug == "wf-2"


async def test_the_gate_rows_own_references_win_over_the_session_fallback():
    from oss.src.core.sessions.types import SessionReference

    interaction = _make_interaction(with_refs=True)
    project_id = uuid4()

    interactions_service = MagicMock()
    interactions_service.fetch_interaction = AsyncMock(return_value=interaction)

    workflows_service = MagicMock()
    workflows_service.invoke_workflow = AsyncMock(return_value=SimpleNamespace())

    turns_service = _turns_service(
        [
            _session_turn(
                project_id,
                references=[SessionReference(key="workflow", id=uuid4(), slug="other")],
            )
        ]
    )

    worker = InteractionsDispatcher(
        run_admission=NoopRunAdmission(),
        workflows_service=workflows_service,
        interactions_service=interactions_service,
        turns_service=turns_service,
    )

    await worker.respond(
        project_id=project_id,
        user_id=uuid4(),
        interaction_id=interaction.id,
        answer={"approved": True},
        approved_by=any_approval(),
    )

    invoke_request = workflows_service.invoke_workflow.await_args.kwargs["request"]
    assert set(invoke_request.references) == {"workflow"}
    assert invoke_request.references["workflow"].slug == "wf-1"
    turns_service.query_turns.assert_not_awaited()


async def test_a_session_with_no_recorded_identity_still_sends_a_reference_less_request():
    interaction = _make_interaction(with_refs=False)
    project_id = uuid4()

    interactions_service = MagicMock()
    interactions_service.fetch_interaction = AsyncMock(return_value=interaction)

    workflows_service = MagicMock()
    workflows_service.invoke_workflow = AsyncMock(return_value=SimpleNamespace())

    worker = InteractionsDispatcher(
        run_admission=NoopRunAdmission(),
        workflows_service=workflows_service,
        interactions_service=interactions_service,
        turns_service=_turns_service([]),
        streams_service=_streams_service(None),
    )

    await worker.respond(
        project_id=project_id,
        user_id=uuid4(),
        interaction_id=interaction.id,
        answer={"approved": True},
        approved_by=any_approval(),
    )

    invoke_request = workflows_service.invoke_workflow.await_args.kwargs["request"]
    assert invoke_request.references is None


def test_keyed_references_drops_families_the_invoke_does_not_accept():
    from oss.src.core.sessions.types import SessionReference
    from oss.src.tasks.asyncio.sessions.interactions_dispatcher import keyed_references

    assert (
        keyed_references(
            [
                SessionReference(key="testset", slug="ts-1"),
                SessionReference(key=None, slug="untyped"),
            ]
        )
        is None
    )
    assert keyed_references([SessionReference(key="application", slug="app-1")]) == {
        "application": {"slug": "app-1"}
    }


@pytest.mark.parametrize("outcome", ["completed", "error"])
async def test_client_tool_answer_replays_questionnaire_result(outcome):
    project_id = uuid4()
    interaction = _make_interaction(
        kind=SessionInteractionKind.client_tool,
        request={
            "tool": "__ag__request_input",
            "tool_call_id": "form-call",
            "args": {"title": "Choose"},
        },
    )
    records = [
        _record(
            project_id,
            source="user",
            rtype="message",
            attributes={"text": "ask a questionnaire"},
        ),
        _record(
            project_id,
            rtype="tool_call",
            attributes={
                "id": "form-call",
                "name": "__ag__request_input",
                "input": {"title": "Choose"},
            },
            index=1,
        ),
    ]
    answer = {
        "tool_call_id": "form-call",
        "tool_name": "__ag__request_input",
        "outcome": outcome,
    }
    result = {"action": "accept", "content": {"selected": "blue", "default": "UTC"}}
    if outcome == "error":
        answer["error"] = "Questionnaire could not be rendered"
    else:
        answer["output"] = result
    dispatch_fn = AsyncMock()
    dispatcher = _dispatcher_with(interaction, records, dispatch_fn)
    execution_id = str(uuid4())
    await dispatcher.respond(
        project_id=project_id,
        user_id=uuid4(),
        interaction_id=interaction.id,
        answer=answer,
        continuation_execution_id=execution_id,
        approved_by=any_approval(),
    )
    request = dispatch_fn.await_args.kwargs["request"]
    assert dispatch_fn.await_args.kwargs["run_id"] == execution_id
    messages = request.data.inputs["messages"]
    assert messages[0] == {"role": "user", "content": "ask a questionnaire"}
    assert messages[-1]["role"] == "assistant"
    assert messages[-1]["content"][-1] == {
        "type": "tool_result",
        "toolCallId": "form-call",
        "toolName": "__ag__request_input",
        "output": answer["error"] if outcome == "error" else result,
        "isError": outcome == "error",
    }
    assert (
        sum(
            block.get("type") == "tool_call"
            for m in messages
            if isinstance(m.get("content"), list)
            for block in m["content"]
        )
        == 1
    )


async def test_original_principal_removed(monkeypatch):
    """The resume runs as the asked run's principal; when it lost access the resume
    is refused before anything is invoked."""
    import oss.src.core.access.service as access_module
    from oss.src.core.access.types import AccessDenied
    from oss.tests.pytest.utils.principals import DenyingAccessService

    monkeypatch.setattr(access_module, "_access_service", DenyingAccessService())
    interaction = _make_interaction().model_copy(update={"turn_id": "turn-1"})
    interactions_service = MagicMock()
    interactions_service.fetch_interaction = AsyncMock(return_value=interaction)
    workflows_service = MagicMock()
    workflows_service.invoke_workflow = AsyncMock()
    dispatcher = InteractionsDispatcher(
        run_admission=NoopRunAdmission(),
        workflows_service=workflows_service,
        interactions_service=interactions_service,
    )
    interactions_service.cancel_session_pending = AsyncMock(return_value=1)
    # Not raised: a task retry must not repeat a refusal.
    await dispatcher.respond(
        project_id=interaction.project_id,
        user_id=uuid4(),
        interaction_id=interaction.id,
        answer={"approved": True},
        approved_by=any_approval(),
    )
    workflows_service.invoke_workflow.assert_not_awaited()
    interactions_service.cancel_session_pending.assert_awaited_once_with(
        project_id=interaction.project_id,
        session_id=interaction.session_id,
        only_turn_id=interaction.turn_id,
    )
    assert AccessDenied  # the refusal type the dispatcher settles


async def test_response_without_envelope_is_settled_not_raised(
    _allowing_access_service,
):
    interaction = _make_interaction().model_copy(
        update={"run_envelope": None, "turn_id": "turn-1"}
    )
    interactions_service = MagicMock()
    interactions_service.fetch_interaction = AsyncMock(return_value=interaction)
    interactions_service.cancel_session_pending = AsyncMock(return_value=1)
    workflows_service = MagicMock()
    workflows_service.invoke_workflow = AsyncMock()
    dispatcher = InteractionsDispatcher(
        run_admission=NoopRunAdmission(),
        workflows_service=workflows_service,
        interactions_service=interactions_service,
    )
    await dispatcher.respond(
        project_id=interaction.project_id,
        user_id=uuid4(),
        interaction_id=interaction.id,
        answer={"approved": True},
        approved_by=any_approval(),
    )
    workflows_service.invoke_workflow.assert_not_awaited()
    interactions_service.cancel_session_pending.assert_awaited_once()


async def test_refused_response_without_a_turn_cancels_that_interaction(
    _allowing_access_service,
):
    from oss.src.core.sessions.interactions.dtos import SessionInteractionStatus

    interaction = _make_interaction().model_copy(update={"run_envelope": None})
    interactions_service = MagicMock()
    interactions_service.fetch_interaction = AsyncMock(return_value=interaction)
    interactions_service.cancel_session_pending = AsyncMock()
    interactions_service.transition_interaction = AsyncMock()
    dispatcher = InteractionsDispatcher(
        run_admission=NoopRunAdmission(),
        workflows_service=MagicMock(),
        interactions_service=interactions_service,
    )
    await dispatcher.respond(
        project_id=interaction.project_id,
        user_id=uuid4(),
        interaction_id=interaction.id,
        answer={"approved": True},
        approved_by=any_approval(),
    )
    interactions_service.cancel_session_pending.assert_not_awaited()
    transition = interactions_service.transition_interaction.await_args.kwargs[
        "transition"
    ]
    assert transition.token == interaction.token
    assert transition.status == SessionInteractionStatus.cancelled


def _denying_admission():
    from oss.src.core.access.dtos import Decision, DecisionReason
    from oss.src.core.sharing.types import AdmissionDenied
    from oss.tests.pytest.utils.sharing import RecordingRunAdmission

    return RecordingRunAdmission(
        refuse=lambda method, kwargs: AdmissionDenied(
            decision=Decision(allowed=False, reason=DecisionReason.RESOURCE_DENIED),
            readable=False,
            boundary=kwargs["boundary"],
        )
    )


async def test_resume_is_admitted_on_the_session_and_dispatches_the_admitted_request():
    """The resume admits the interaction's session and the resumed turn's target
    right before the dispatch, and dispatches the same request object."""
    from oss.tests.pytest.utils.sharing import RecordingRunAdmission

    interaction = _make_interaction()
    interactions_service = MagicMock()
    interactions_service.fetch_interaction = AsyncMock(return_value=interaction)
    dispatch_fn = AsyncMock(return_value="run-1")
    admission = RecordingRunAdmission()
    dispatcher = InteractionsDispatcher(
        run_admission=admission,
        workflows_service=MagicMock(),
        interactions_service=interactions_service,
        dispatch_fn=dispatch_fn,
    )
    envelope = interaction.run_envelope
    await dispatcher.respond_many(
        project_id=interaction.project_id,
        user_id=uuid4(),
        interaction_answers=[(interaction.id, {"value": 1})],
        envelope=envelope,
    )

    assert admission.methods() == ["admit_request"]
    admitted = admission.calls[0][1]
    assert admitted["boundary"] == "approval_resume"
    assert admitted["session_id"] == interaction.session_id
    assert admitted["envelope"] == envelope
    assert dispatch_fn.await_args.kwargs["request"] is admitted["request"]


@pytest.mark.parametrize("session_turn_id", ["turn-start", None])
async def test_respond_many_sends_the_session_turn_id_in_meta(session_turn_id):
    interaction = _make_interaction()
    interactions_service = MagicMock()
    interactions_service.fetch_interaction = AsyncMock(return_value=interaction)
    dispatch_fn = AsyncMock(return_value="run-1")
    dispatcher = InteractionsDispatcher(
        run_admission=NoopRunAdmission(),
        workflows_service=MagicMock(),
        interactions_service=interactions_service,
        dispatch_fn=dispatch_fn,
    )
    control_command_id = uuid4()
    await dispatcher.respond_many(
        project_id=interaction.project_id,
        user_id=uuid4(),
        interaction_answers=[(interaction.id, {"value": 1})],
        envelope=interaction.run_envelope,
        control_command_id=control_command_id,
        continuation_execution_id="resume-1",
        session_turn_id=session_turn_id,
    )

    kwargs = dispatch_fn.await_args.kwargs
    meta = kwargs["request"].meta
    assert kwargs["run_id"] == "resume-1"
    assert meta["control_command_id"] == str(control_command_id)
    if session_turn_id is None:
        assert "session_turn_id" not in meta
    else:
        assert meta["session_turn_id"] == "turn-start"


async def test_refused_resume_raises_for_the_command_delivery_and_dispatches_nothing():
    """`respond_many` (the command path) lets `AdmissionDenied` up, so the delivery
    settles the command terminally."""
    from oss.src.core.access.types import AccessDenied

    interaction = _make_interaction()
    interactions_service = MagicMock()
    interactions_service.fetch_interaction = AsyncMock(return_value=interaction)
    dispatch_fn = AsyncMock()
    dispatcher = InteractionsDispatcher(
        run_admission=_denying_admission(),
        workflows_service=MagicMock(),
        interactions_service=interactions_service,
        dispatch_fn=dispatch_fn,
    )
    with pytest.raises(AccessDenied):
        await dispatcher.respond_many(
            project_id=interaction.project_id,
            user_id=uuid4(),
            interaction_answers=[(interaction.id, {"value": 1})],
            envelope=interaction.run_envelope,
        )
    dispatch_fn.assert_not_awaited()


async def test_refused_resume_through_respond_cancels_the_turn(
    _allowing_access_service,
):
    """`respond` (a channel's answer) settles a refused admission like a refused
    recheck: the turn's pending interactions are cancelled, nothing runs, nothing is
    raised."""

    interaction = _make_interaction().model_copy(update={"turn_id": "turn-1"})
    interactions_service = MagicMock()
    interactions_service.fetch_interaction = AsyncMock(return_value=interaction)
    interactions_service.cancel_session_pending = AsyncMock(return_value=1)
    dispatch_fn = AsyncMock()
    dispatcher = InteractionsDispatcher(
        run_admission=_denying_admission(),
        workflows_service=MagicMock(),
        interactions_service=interactions_service,
        dispatch_fn=dispatch_fn,
    )
    await dispatcher.respond(
        project_id=interaction.project_id,
        user_id=uuid4(),
        interaction_id=interaction.id,
        answer={"approved": True},
        approved_by=any_approval(),
    )
    dispatch_fn.assert_not_awaited()
    interactions_service.cancel_session_pending.assert_awaited_once_with(
        project_id=interaction.project_id,
        session_id=interaction.session_id,
        only_turn_id="turn-1",
    )


def _run_credential_approval():
    from oss.src.core.access.dtos import PrincipalKind, PrincipalRef, RunApproval

    user_id = uuid4()
    return RunApproval(
        principal=PrincipalRef(kind=PrincipalKind.HUMAN, id=user_id),
        user_id=user_id,
        is_run_credential=True,
    )


async def test_respond_refuses_an_answer_sent_with_a_run_credential():
    """The channel path reaches `respond` without the route. A run credential's answer
    changes nothing: the interaction is not read, cancelled or resumed."""
    interaction = _make_interaction(kind=SessionInteractionKind.user_approval)
    dispatch_fn = AsyncMock()
    worker = _dispatcher_with(interaction, [], dispatch_fn)
    worker.interactions_service.cancel_session_pending = AsyncMock()
    worker.interactions_service.transition_interaction = AsyncMock()

    await worker.respond(
        project_id=uuid4(),
        user_id=uuid4(),
        interaction_id=interaction.id,
        answer={"approved": True},
        approved_by=_run_credential_approval(),
    )

    worker.interactions_service.fetch_interaction.assert_not_called()
    worker.interactions_service.cancel_session_pending.assert_not_called()
    worker.interactions_service.transition_interaction.assert_not_called()
    dispatch_fn.assert_not_called()


async def test_respond_many_refuses_an_envelope_approved_with_a_run_credential():
    from oss.src.core.access.types import AccessDenied

    interaction = _make_interaction(kind=SessionInteractionKind.user_approval)
    dispatch_fn = AsyncMock()
    worker = _dispatcher_with(interaction, [], dispatch_fn)

    with pytest.raises(AccessDenied):
        await worker.respond_many(
            project_id=uuid4(),
            user_id=uuid4(),
            interaction_answers=[(interaction.id, {"approved": True})],
            envelope=make_envelope(approved_by=_run_credential_approval()),
        )

    worker.interactions_service.fetch_interaction.assert_not_called()
    dispatch_fn.assert_not_called()


def _client_tool_interaction(*, token, tool_call_id, tool, args, turn_id):
    interaction = _make_interaction(
        kind=SessionInteractionKind.client_tool,
        request={"tool": tool, "tool_call_id": tool_call_id, "args": args},
    )
    return interaction.model_copy(update={"token": token, "turn_id": turn_id})


def _saved(event):
    return SessionRecord(**event.model_dump(exclude={"quarantined_at"}))


def _tool_results(messages, tool_call_id):
    return [
        block
        for message in messages
        if isinstance(message.get("content"), list)
        for block in message["content"]
        if block.get("type") == "tool_result"
        and block.get("toolCallId") == tool_call_id
    ]


async def _answer(interaction, records, answer):
    """Answer one interaction; returns the resume messages and the records it saved."""
    interactions_service = MagicMock()
    interactions_service.fetch_interaction = AsyncMock(return_value=interaction)
    records_service = MagicMock()
    records_service.get_records = AsyncMock(return_value=records)
    records_service.append_many = AsyncMock(return_value=[])
    dispatch_fn = AsyncMock()
    await InteractionsDispatcher(
        run_admission=NoopRunAdmission(),
        workflows_service=MagicMock(),
        interactions_service=interactions_service,
        records_service=records_service,
        dispatch_fn=dispatch_fn,
    ).respond(
        project_id=interaction.project_id,
        user_id=uuid4(),
        interaction_id=interaction.id,
        answer=answer,
        approved_by=any_approval(),
    )
    saved = [
        event
        for call in records_service.append_many.await_args_list
        for event in call.kwargs["events"]
    ]
    return dispatch_fn.await_args.kwargs["request"].data.inputs["messages"], saved


async def test_a_client_tool_answer_survives_the_next_pause():
    """The person answers a form, the resumed turn asks for a connection, and the
    resume after that still carries the form answer, once."""
    form = _client_tool_interaction(
        token="tok-form",
        tool_call_id="form-call",
        tool="request_input",
        args={"message": "Three choices"},
        turn_id="turn-1",
    )
    project_id = form.project_id
    turn_1 = [
        _record(
            project_id,
            source="user",
            rtype="message",
            attributes={"text": "build me a changelog writer"},
        ),
        _record(
            project_id,
            rtype="tool_call",
            attributes={
                "id": "form-call",
                "name": "request_input",
                "input": {"message": "Three choices"},
            },
            index=1,
        ),
    ]
    form_answer = {"outcome": "completed", "output": {"tone": "short"}}

    messages, saved = await _answer(form, turn_1, form_answer)

    assert len(_tool_results(messages, "form-call")) == 1
    assert [(e.record_type, e.attributes, e.turn_id) for e in saved] == [
        (
            "tool_result",
            {
                "type": "tool_result",
                "id": "form-call",
                "output": {"tone": "short"},
                "isError": False,
            },
            "turn-1",
        )
    ]
    assert saved[0].timestamp is not None

    # A redelivery of the same answer finds its record: the result is not added again,
    # and nothing is saved again, so the answer keeps its place in the transcript.
    redelivered, saved_again = await _answer(
        form, [*turn_1, _saved(saved[0])], form_answer
    )
    assert len(_tool_results(redelivered, "form-call")) == 1
    assert saved_again == []

    connect = _client_tool_interaction(
        token="tok-connect",
        tool_call_id="connect-call",
        tool="request_connection",
        args={"integration": "github"},
        turn_id="turn-2",
    ).model_copy(update={"project_id": project_id})
    turn_2 = [
        _record(
            project_id,
            rtype="tool_call",
            attributes={
                "id": "connect-call",
                "name": "request_connection",
                "input": {"integration": "github"},
            },
            index=2,
        ),
    ]

    messages, _ = await _answer(
        connect,
        [*turn_1, _saved(saved[0]), *turn_2],
        {"outcome": "completed", "output": {"connected": True}},
    )

    form_results = _tool_results(messages, "form-call")
    assert len(form_results) == 1
    assert form_results[0]["output"] == {"tone": "short"}
    assert form_results[0]["toolName"] == "request_input"
    assert len(_tool_results(messages, "connect-call")) == 1


async def test_an_approval_answer_saves_no_tool_result_record():
    project_id = uuid4()
    interaction = _make_interaction(kind=SessionInteractionKind.user_approval)
    interaction = interaction.model_copy(update={"project_id": project_id})

    _, saved = await _answer(
        interaction, _approval_records(project_id), {"approved": True}
    )

    assert saved == []


async def test_a_client_tool_error_answer_is_saved_as_an_error_result():
    form = _client_tool_interaction(
        token="tok-form",
        tool_call_id="form-call",
        tool="request_input",
        args={},
        turn_id="turn-1",
    )
    _, saved = await _answer(
        form, [], {"outcome": "error", "error": "The form could not be shown"}
    )

    assert saved[0].attributes["output"] == "The form could not be shown"
    assert saved[0].attributes["isError"] is True


async def test_a_failed_answer_save_dispatches_nothing():
    form = _client_tool_interaction(
        token="tok-form",
        tool_call_id="form-call",
        tool="request_input",
        args={},
        turn_id="turn-1",
    )
    interactions_service = MagicMock()
    interactions_service.fetch_interaction = AsyncMock(return_value=form)
    records_service = MagicMock()
    records_service.get_records = AsyncMock(return_value=[])
    records_service.append_many = AsyncMock(side_effect=RuntimeError("db down"))
    dispatch_fn = AsyncMock()
    dispatcher = InteractionsDispatcher(
        run_admission=NoopRunAdmission(),
        workflows_service=MagicMock(),
        interactions_service=interactions_service,
        records_service=records_service,
        dispatch_fn=dispatch_fn,
    )

    with pytest.raises(RuntimeError):
        await dispatcher.respond_many(
            project_id=form.project_id,
            user_id=uuid4(),
            interaction_answers=[(form.id, {"outcome": "completed", "output": {}})],
            envelope=form.run_envelope,
        )
    dispatch_fn.assert_not_awaited()


async def test_a_failed_records_read_saves_and_dispatches_nothing_for_a_client_tool():
    form = _client_tool_interaction(
        token="tok-form",
        tool_call_id="form-call",
        tool="request_input",
        args={},
        turn_id="turn-1",
    )
    interactions_service = MagicMock()
    interactions_service.fetch_interaction = AsyncMock(return_value=form)
    records_service = MagicMock()
    records_service.get_records = AsyncMock(side_effect=RuntimeError("db down"))
    records_service.append_many = AsyncMock(return_value=[])
    dispatch_fn = AsyncMock()
    dispatcher = InteractionsDispatcher(
        run_admission=NoopRunAdmission(),
        workflows_service=MagicMock(),
        interactions_service=interactions_service,
        records_service=records_service,
        dispatch_fn=dispatch_fn,
    )

    with pytest.raises(RuntimeError):
        await dispatcher.respond_many(
            project_id=form.project_id,
            user_id=uuid4(),
            interaction_answers=[(form.id, {"outcome": "completed", "output": {}})],
            envelope=form.run_envelope,
        )
    records_service.append_many.assert_not_awaited()
    dispatch_fn.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize("origin", ["schedule", "subscription"])
async def test_a_resume_of_a_trigger_turn_is_admitted_only_for_the_revision_it_ran(
    origin, monkeypatch
):
    """The resume of a trigger's turn runs with the trigger's authority. Admission
    rejects a different, unresolved or unnamed revision before the invoke, and accepts
    the revision the gated turn ran."""

    from oss.src.core.sessions.interactions.dtos import (
        SessionInteraction,
        SessionInteractionData,
        SessionInteractionStatus,
    )
    from oss.src.core.shared.dtos import Reference
    from oss.src.core.sharing.admission import RunAdmission
    from oss.src.core.sharing.types import AdmissionDenied
    from oss.src.core.workflows.dtos import ResolvedTarget
    from oss.tests.pytest.utils.principals import AllowingAccessService
    from oss.tests.pytest.utils.sharing import register_sharing_service_for_tests

    register_sharing_service_for_tests(monkeypatch)
    ran = ResolvedTarget(artifact_id=uuid4(), revision_id=uuid4())
    envelope = make_envelope(origin=origin)

    async def resume(target, references):
        interaction = SessionInteraction(
            run_envelope=envelope,
            id=uuid4(),
            project_id=uuid4(),
            session_id="sess-test-1",
            token="tok-abc",
            kind=SessionInteractionKind.user_input,
            status=SessionInteractionStatus.pending,
            data=SessionInteractionData(references=references),
        )
        interactions_service = MagicMock()
        interactions_service.fetch_interaction = AsyncMock(return_value=interaction)
        workflows_service = MagicMock()
        workflows_service.resolve_request_target = AsyncMock(return_value=target)
        workflows_service.invoke_workflow = AsyncMock(return_value=SimpleNamespace())
        worker = InteractionsDispatcher(
            run_admission=RunAdmission(
                access_service=AllowingAccessService(),
                workflows_service=workflows_service,
            ),
            workflows_service=workflows_service,
            interactions_service=interactions_service,
        )
        try:
            await worker.respond_many(
                project_id=uuid4(),
                user_id=uuid4(),
                interaction_answers=[(interaction.id, {"approved": True})],
                envelope=envelope,
            )
        except AdmissionDenied:
            workflows_service.invoke_workflow.assert_not_awaited()
            return False
        workflows_service.invoke_workflow.assert_awaited_once()
        return True

    named = {
        "workflow": Reference(slug="__ag__builder"),
        "workflow_revision": Reference(id=ran.revision_id),
    }
    changed = ResolvedTarget(artifact_id=ran.artifact_id, revision_id=uuid4())
    assert await resume(changed, named) is False
    assert await resume(None, named) is False
    assert await resume(ran, {"workflow": Reference(slug="__ag__builder")}) is False
    assert await resume(ran, named) is True


def _deny_edit_workflows(monkeypatch):
    from types import SimpleNamespace

    from oss.src.core.access.dtos import Decision, DecisionReason
    from oss.src.core.access.permissions.types import Permission
    from oss.src.core.access.types import AccessDenied
    from oss.src.tasks.asyncio.sessions import interactions_dispatcher as module

    async def _require(*, envelope, action, resource=None):
        if action == Permission.EDIT_WORKFLOWS:
            raise AccessDenied(
                decision=Decision(
                    allowed=False, reason=DecisionReason.MISSING_CAPABILITY
                )
            )

    monkeypatch.setattr(
        module, "get_access_service", lambda: SimpleNamespace(require=_require)
    )
    return module


async def test_respond_resumes_by_the_pinned_revision_for_a_principal_who_cannot_edit(
    monkeypatch,
):
    """A principal without edit_workflows resumes the exact revision the turn ran."""
    from oss.src.core.shared.dtos import Reference

    module = _deny_edit_workflows(monkeypatch)
    revision_id = uuid4()
    pinned = {
        "workflow": Reference(slug="wf-1"),
        "workflow_revision": Reference(id=revision_id),
    }

    async def _references(**_kwargs):
        return pinned

    monkeypatch.setattr(module, "resolve_interaction_references", _references)

    project_id = uuid4()
    interaction = _make_interaction(
        kind=SessionInteractionKind.user_approval,
        parameters=_EFFECTIVE_PARAMETERS,
    )
    dispatch_fn = AsyncMock()
    dispatcher = _dispatcher_with(
        interaction, _approval_records(project_id), dispatch_fn
    )

    await dispatcher.respond(
        project_id=project_id,
        user_id=uuid4(),
        interaction_id=interaction.id,
        answer={"approved": True},
        approved_by=any_approval(),
    )

    request = dispatch_fn.await_args.kwargs["request"]
    assert request.data.parameters is None
    assert request.references["workflow_revision"].id == revision_id


async def test_respond_settles_when_the_revision_is_not_recorded(monkeypatch):
    """A resume needs the pinned revision of the turn. The refusal is final:
    the turn's pending interactions are cancelled and no task retry repeats it."""
    _deny_edit_workflows(monkeypatch)
    project_id = uuid4()
    interaction = _make_interaction(
        kind=SessionInteractionKind.user_approval,
        parameters=_EFFECTIVE_PARAMETERS,
    ).model_copy(update={"turn_id": "turn-1"})
    dispatch_fn = AsyncMock()
    dispatcher = _dispatcher_with(
        interaction, _approval_records(project_id), dispatch_fn
    )
    dispatcher.interactions_service.cancel_session_pending = AsyncMock(return_value=1)

    await dispatcher.respond(
        project_id=project_id,
        user_id=uuid4(),
        interaction_id=interaction.id,
        answer={"approved": True},
        approved_by=any_approval(),
    )
    dispatch_fn.assert_not_awaited()
    dispatcher.interactions_service.cancel_session_pending.assert_awaited_once_with(
        project_id=project_id,
        session_id=interaction.session_id,
        only_turn_id="turn-1",
    )


async def test_resume_refused_for_an_unrecorded_revision_carries_its_decision(
    monkeypatch,
):
    """Command delivery turns the decision into the agent error; it must carry a reason."""
    from oss.src.core.access.dtos import PrincipalKind
    from oss.src.core.access.principals import access_denied_error
    from oss.src.core.access.types import AccessDenied

    _deny_edit_workflows(monkeypatch)
    project_id = uuid4()
    interaction = _make_interaction(
        kind=SessionInteractionKind.user_approval,
        parameters=_EFFECTIVE_PARAMETERS,
    )
    dispatch_fn = AsyncMock()
    dispatcher = _dispatcher_with(
        interaction, _approval_records(project_id), dispatch_fn
    )
    with pytest.raises(AccessDenied, match="cannot be resumed") as refused:
        await dispatcher.respond_many(
            project_id=project_id,
            user_id=uuid4(),
            interaction_answers=[(interaction.id, {"approved": True})],
            envelope=interaction.run_envelope,
        )
    dispatch_fn.assert_not_awaited()
    access_denied_error(
        decision=refused.value.decision,
        principal_kind=PrincipalKind.HUMAN,
        project_id=project_id,
    )


def _two_person_turn():
    """Two rows of one turn, each asked by its own person with its own configuration."""
    from oss.src.core.shared.dtos import Reference

    def _row(name):
        row = _make_interaction(
            kind=SessionInteractionKind.user_approval, parameters={"agent": name}
        )
        row.token = f"tok-{name}"
        row.data.references = {"workflow": Reference(slug=name)}
        return row

    first, second = _row("first"), _row("second")
    assert first.run_envelope.authority != second.run_envelope.authority
    return first, second


async def _resume_turn(rows, *, envelope):
    by_id = {row.id: row for row in rows}

    async def _fetch(*, project_id, interaction_id):
        return by_id[interaction_id]

    dispatch_fn = AsyncMock()
    dispatcher = _dispatcher_with(rows[0], [], dispatch_fn)
    dispatcher.interactions_service.fetch_interaction = _fetch
    await dispatcher.respond_many(
        project_id=uuid4(),
        user_id=uuid4(),
        interaction_answers=[(row.id, {"approved": True}) for row in rows],
        envelope=envelope,
    )
    return dispatch_fn.await_args.kwargs


@pytest.mark.parametrize("runs_as", ["first", "second"])
async def test_resume_uses_the_configuration_of_the_person_it_runs_as(
    _allowing_access_service, runs_as
):
    """The answered rows come in the order they were created, whoever the resume runs as."""
    rows = _two_person_turn()
    own = rows[0] if runs_as == "first" else rows[1]
    sent = await _resume_turn(rows, envelope=own.run_envelope)
    assert sent["envelope"].authority == own.run_envelope.authority
    assert sent["request"].data.parameters == {"agent": runs_as}
    assert sent["request"].references["workflow"].slug == runs_as


async def test_resume_without_a_row_of_the_person_it_runs_as_is_refused(
    _allowing_access_service,
):
    from oss.src.core.access.types import AccessDenied

    with pytest.raises(AccessDenied) as refused:
        await _resume_turn(_two_person_turn(), envelope=make_envelope())
    assert refused.value.decision.reason is not None
