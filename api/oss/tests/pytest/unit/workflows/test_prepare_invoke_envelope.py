"""The invoke prelude signs the caller's run envelope into the run credential."""

import inspect
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock
from uuid import uuid4

import pytest
from jwt import decode, get_unverified_header

import oss.src.core.workflows.service as workflows_service_module
from oss.src.core.access.context import get_request_memo
from oss.src.core.access.dtos import RunDeadline
from oss.src.core.access.principals import (
    envelope_from_claims,
    envelope_from_json,
    envelope_to_json,
)
from oss.src.core.sessions.interactions.dtos import (
    SessionInteraction,
    SessionInteractionData,
    SessionInteractionKind,
    SessionInteractionStatus,
)
from oss.src.core.shared.dtos import Reference
from oss.src.core.sharing.dtos import AccessPolicy, Visibility
from oss.src.core.workflows.service import WorkflowsService
from oss.src.core.workflows.types import ParentRunExpired
from oss.src.middlewares import auth as auth_module
from oss.src.tasks.asyncio.sessions.interactions_dispatcher import (
    InteractionsDispatcher,
)
from oss.src.utils.env import env
from oss.src.utils.exceptions import UnauthorizedException
from oss.tests.pytest.utils.memberships import RecordingRbac
from oss.tests.pytest.utils.principals import (
    InMemoryPrincipalsDAO,
    any_approval,
    make_envelope,
)
from oss.tests.pytest.utils.sharing import NoopRunAdmission, SharingWorld

SECRET_KEY = "unit-test-secret-key-with-32-bytes"
TOKEN_KEY = "unit-test-token-key-with-32-bytes-0"  # gitleaks:allow


@pytest.fixture
def prelude(monkeypatch):
    project_id, organization_id = uuid4(), uuid4()
    monkeypatch.setattr(auth_module, "_SECRET_KEY", SECRET_KEY)
    monkeypatch.setattr(auth_module, "_SECRET_TOKEN_KEY", SECRET_KEY)
    monkeypatch.setattr(
        workflows_service_module,
        "get_project_by_id",
        AsyncMock(
            return_value=SimpleNamespace(
                workspace_id=uuid4(), organization_id=organization_id
            )
        ),
    )
    service = WorkflowsService(workflows_dao=AsyncMock())
    service._ensure_request_revision = AsyncMock(return_value=None)
    service._stamp_session_context = AsyncMock()
    service._get_revision_data = lambda request: SimpleNamespace(
        parameters=None, url="http://services/agent", uri=None
    )
    return SimpleNamespace(
        service=service, project_id=project_id, organization_id=organization_id
    )


def _claims(credentials: str, *, key: str = SECRET_KEY) -> dict:
    return decode(
        jwt=credentials.removeprefix("Secret "),
        key=key,
        algorithms=["HS256"],
        options={"verify_aud": False},
    )


def _envelope_of(credentials: str):
    claims = _claims(credentials)
    keys = ("principal", "restrictions", "authority", "run", "sender", "approved_by")
    return envelope_from_claims(claims={k: claims[k] for k in keys if k in claims})


async def test_prepare_invoke_writes_claims_and_run_id(prelude):
    envelope = make_envelope(
        project_id=prelude.project_id, organization_id=prelude.organization_id
    )
    credentials, _ = await prelude.service._prepare_invoke(
        project_id=prelude.project_id,
        user_id=envelope.authority.principal.id,
        request=SimpleNamespace(session_id=None, meta={"run_id": "turn-7"}),
        envelope=envelope,
        run_deadline=None,
    )
    signed = _envelope_of(credentials)
    assert signed.authority == envelope.authority
    assert signed.sender == envelope.sender
    assert signed.context.run_id == "turn-7"
    assert signed.context.origin == envelope.context.origin


async def test_prepare_invoke_under_key_carries_api_key(prelude):
    envelope = make_envelope(
        kind="api_key",
        origin="api",
        origin_id="key-1",
        sender=None,
        project_id=prelude.project_id,
        organization_id=prelude.organization_id,
    )
    credentials, _ = await prelude.service._prepare_invoke(
        project_id=prelude.project_id,
        user_id=uuid4(),
        request=SimpleNamespace(session_id=None, meta=None),
        envelope=envelope,
        run_deadline=None,
    )
    signed = _envelope_of(credentials)
    assert signed.authority.principal.kind.value == "api_key"
    assert signed.context.origin_id == "key-1" and signed.sender is None


async def test_an_envelope_of_another_project_is_refused_at_mint(prelude):
    with pytest.raises(ValueError):
        await prelude.service._prepare_invoke(
            project_id=prelude.project_id,
            user_id=uuid4(),
            request=SimpleNamespace(session_id=None, meta=None),
            envelope=make_envelope(),  # another project and organization
            run_deadline=None,
        )


@pytest.mark.parametrize(
    "fn",
    [
        WorkflowsService._prepare_invoke,
        WorkflowsService.invoke_workflow,
        WorkflowsService.invoke_workflow_detached,
        auth_module.sign_secret_token,
    ],
)
def test_envelope_is_a_required_keyword(fn):
    parameter = inspect.signature(fn).parameters["envelope"]
    assert parameter.kind is inspect.Parameter.KEYWORD_ONLY
    assert parameter.default is inspect.Parameter.empty


def test_inspect_workflow_is_gone():
    assert not hasattr(WorkflowsService, "inspect_workflow")


async def _prepare(prelude, *, envelope, user_id):
    credentials, _ = await prelude.service._prepare_invoke(
        project_id=prelude.project_id,
        user_id=user_id,
        request=SimpleNamespace(session_id=None, meta={}),
        envelope=envelope,
        run_deadline=None,
    )
    return _claims(credentials)


def _scoped(prelude, **kwargs):
    return make_envelope(
        project_id=prelude.project_id, organization_id=prelude.organization_id, **kwargs
    )


async def test_resumed_token_user_is_the_run_acting_user_not_the_approver(prelude):
    """Alice's run approved by Bob: the minted token's user is Alice (the principal's
    acting user), never Bob, so no route sees Alice's principal with Bob's id."""

    alice, bob = uuid4(), uuid4()
    claims = await _prepare(
        prelude,
        envelope=_scoped(prelude, kind="human", principal_id=alice),
        user_id=bob,
    )
    assert claims["user_id"] == str(alice)
    assert claims["principal"]["id"] == str(alice)


async def test_api_key_token_user_is_the_key_creator(prelude, _allowing_access_service):
    creator = uuid4()
    envelope = _scoped(
        prelude, kind="api_key", origin="api", origin_id="k", sender=None
    )
    _allowing_access_service.acting_users[envelope.authority.principal.id] = creator
    claims = await _prepare(prelude, envelope=envelope, user_id=uuid4())
    assert claims["user_id"] == str(creator)


async def test_inactive_principal_gets_no_token(prelude, monkeypatch):
    import oss.src.core.access.service as access_module
    from oss.src.core.access.types import MissingPrincipal
    from oss.tests.pytest.utils.principals import AllowingAccessService

    class _Inactive(AllowingAccessService):
        async def acting_user_id(self, *, authority):
            return None

    monkeypatch.setattr(access_module, "_access_service", _Inactive())
    warning = Mock()
    monkeypatch.setattr(workflows_service_module.log, "warning", warning)
    envelope = _scoped(prelude)
    with pytest.raises(MissingPrincipal):
        await _prepare(prelude, envelope=envelope, user_id=uuid4())
    warning.assert_called_once_with(
        "[access] run credential denied",
        project_id=str(prelude.project_id),
        principal_kind="human",
        principal_id=str(envelope.authority.principal.id),
        action="issue_run_credential",
        reason="principal_inactive",
    )


async def test_prepare_invoke_writes_the_resolved_agent_never_the_callers(prelude):
    agent_id = uuid4()
    prelude.service._ensure_request_revision = AsyncMock(
        return_value=SimpleNamespace(workflow_id=agent_id)
    )
    envelope = make_envelope(
        project_id=prelude.project_id, organization_id=prelude.organization_id
    )
    credentials, _ = await prelude.service._prepare_invoke(
        project_id=prelude.project_id,
        user_id=envelope.authority.principal.id,
        request=SimpleNamespace(
            session_id=None,
            meta={"run_agent_id": str(uuid4())},
            references={"workflow": {"id": str(uuid4())}},
        ),
        envelope=envelope,
        run_deadline=None,
    )
    assert _claims(credentials)["run_agent_id"] == str(agent_id)


async def _claim_of(prelude, *, references, resolved):
    prelude.service.resolve_agent_artifact_id = resolved
    envelope = make_envelope(
        project_id=prelude.project_id, organization_id=prelude.organization_id
    )
    credentials, _ = await prelude.service._prepare_invoke(
        project_id=prelude.project_id,
        user_id=envelope.authority.principal.id,
        request=SimpleNamespace(session_id=None, meta=None, references=references),
        envelope=envelope,
        run_deadline=None,
    )
    return _claims(credentials).get("run_agent_id")


async def test_a_request_carrying_its_revision_names_the_agent_it_references(
    prelude, _allowing_access_service
):
    """A session the API starts sends its revision inline, so the prelude resolves
    nothing; the agent comes from the references, resolved in the project."""
    agent_id = uuid4()
    resolved = AsyncMock(return_value=agent_id)
    claim = await _claim_of(
        prelude,
        references={"workflow": {"slug": "quote"}},
        resolved=resolved,
    )
    assert claim == str(agent_id)
    elements = resolved.await_args.kwargs["references"]
    assert [(e.key, e.slug) for e in elements] == [("workflow", "quote")]
    decision = _allowing_access_service.decisions[-1]
    assert decision["resource"].id == str(agent_id)
    assert decision["action"].value == "run_workflows"


async def test_an_agent_the_principal_may_not_run_gets_no_claim(prelude, monkeypatch):
    import oss.src.core.access.service as access_module
    from oss.src.core.access.dtos import Decision, DecisionReason
    from oss.tests.pytest.utils.principals import AllowingAccessService

    class _Refusing(AllowingAccessService):
        async def decide(self, **kwargs):
            return Decision(allowed=False, reason=DecisionReason.RESOURCE_DENIED)

    monkeypatch.setattr(access_module, "_access_service", _Refusing())
    claim = await _claim_of(
        prelude,
        references={"workflow": {"id": str(uuid4())}},
        resolved=AsyncMock(return_value=uuid4()),
    )
    assert claim is None


async def test_an_unresolved_reference_or_an_inline_run_gets_no_claim(prelude):
    from oss.src.core.workflows.types import AgentReferenceUnresolved

    unresolved = await _claim_of(
        prelude,
        references={"workflow": {"id": str(uuid4())}},
        resolved=AsyncMock(side_effect=AgentReferenceUnresolved()),
    )
    inline = await _claim_of(
        prelude, references=None, resolved=AsyncMock(return_value=None)
    )
    assert unresolved is None
    assert inline is None


# -- the run_session_id claim (design D31) ---------------------------------------------


async def test_prepare_invoke_binds_the_requests_session(
    prelude, _allowing_access_service
):
    """Channel, schedule, child, queued and continuation turns: the request's session,
    after `bind_run_session` checks `RUN_SESSIONS` on it."""
    envelope = _scoped(prelude)
    credentials, _ = await prelude.service._prepare_invoke(
        project_id=prelude.project_id,
        user_id=envelope.authority.principal.id,
        request=SimpleNamespace(meta={}, session_id="sess-7"),
        envelope=envelope,
        run_deadline=None,
    )
    assert _claims(credentials)["run_session_id"] == "sess-7"
    (decision,) = [
        d
        for d in _allowing_access_service.decisions
        if getattr(d.get("resource"), "id", None) == "sess-7"
    ]
    assert decision["action"].value == "run_sessions"
    assert decision["authority"] == envelope.authority


async def test_prepare_invoke_names_no_session_the_authority_may_not_run(
    prelude, monkeypatch
):
    import oss.src.core.access.service as access_module
    from oss.tests.pytest.utils.principals import DenyingAccessService

    class _DenySessions(DenyingAccessService):
        async def acting_user_id(self, *, authority):
            return authority.principal.id

    monkeypatch.setattr(access_module, "_access_service", _DenySessions())
    envelope = _scoped(prelude)
    credentials, _ = await prelude.service._prepare_invoke(
        project_id=prelude.project_id,
        user_id=envelope.authority.principal.id,
        request=SimpleNamespace(meta={}, session_id="sess-7"),
        envelope=envelope,
        run_deadline=None,
    )
    assert "run_session_id" not in _claims(credentials)


async def test_prepare_invoke_without_a_session_names_none(prelude):
    envelope = _scoped(prelude)
    credentials, _ = await prelude.service._prepare_invoke(
        project_id=prelude.project_id,
        user_id=envelope.authority.principal.id,
        request=SimpleNamespace(meta={}, session_id=None),
        envelope=envelope,
        run_deadline=None,
    )
    assert "run_session_id" not in _claims(credentials)


@pytest.mark.parametrize(
    "allowed,uri,parameters,inline,default_provider,code_runner,refused",
    [
        (
            False,
            "agent",
            {"agent": {"sandbox": {"kind": "local"}}},
            None,
            "daytona",
            "local",
            True,
        ),
        (
            False,
            "agent",
            {"agent": {"sandbox": {"kind": "daytona"}}},
            None,
            "local",
            "local",
            False,
        ),
        (
            False,
            "agent",
            {"sandbox": {"kind": "inprocess"}},
            None,
            "local",
            "local",
            False,
        ),
        (
            False,
            "agent",
            {"sandbox": {"kind": "daytona"}},
            {"agent": {"sandbox": {"kind": "local"}}},
            "daytona",
            "local",
            True,
        ),
        (
            False,
            "agent",
            {"sandbox": {"kind": "local"}},
            {"sandbox": {"kind": "daytona"}},
            "local",
            "local",
            False,
        ),
        (False, "agent", {"sandbox": {"kind": "local"}}, {}, "daytona", "local", True),
        (False, "agent", {}, None, "local", "daytona", True),
        (False, "agent", {}, None, "daytona", "local", False),
        (
            False,
            "agenta:builtin:auto_custom_code_run:v0",
            {},
            None,
            "daytona",
            "local",
            True,
        ),
        (False, "agenta:custom:code:v0", {}, None, "local", "Daytona", False),
        (True, "agent", {}, None, "local", "local", False),
        (True, "agenta:custom:code:v0", {}, None, "local", "local", False),
    ],
)
async def test_prepare_invoke_sandbox_policy(
    prelude,
    monkeypatch,
    allowed,
    uri,
    parameters,
    default_provider,
    code_runner,
    refused,
    inline,
):
    await _check_sandbox_policy(
        prelude,
        monkeypatch,
        allowed,
        uri,
        parameters,
        inline,
        default_provider,
        code_runner,
        refused,
    )


_EMBED = {"@ag.embed": {"@ag.references": {"workflow": {"slug": "config"}}}}


@pytest.mark.parametrize(
    "allowed,uri,url,parameters,refused",
    [
        (
            False,
            "chat",
            "http://services/base/agent/v0",
            {"sandbox": {"kind": "local"}},
            True,
        ),
        (False, "agent", "http://services/base/code/v0", {}, True),
        (False, None, "http://services/base/auto_custom_code_run/v0", {}, True),
        (
            False,
            "agent",
            "http://tenant/agent/v0",
            {"sandbox": {"kind": "local"}},
            False,
        ),
        (False, "agenta:builtin:code:v0", None, {}, True),
        # The services root picks the handler from the URI.
        (False, "agenta:custom:code:v0", "http://services/base", {}, True),
        (
            False,
            "agenta:builtin:agent:v0",
            "http://services/base/",
            {"sandbox": {"kind": "local"}},
            True,
        ),
        (False, "agenta:builtin:chat:v0", "http://services/base", {}, False),
        (False, None, "http://services/base", {}, True),
        (False, "user:custom:mine:v0", "http://services/base", {}, True),
        (True, None, "http://services/base", {}, False),
        # A repeated public prefix reaches the same mounts, whatever the URI says.
        (False, "chat", "http://services/base/services/code/v0", {}, True),
        (False, "chat", "http://services/base/services/services/code/v0", {}, True),
        (False, "code", "http://services/base/services/chat/v0", {}, False),
        (False, "chat", "http://services/base/other/code/v0", {}, True),
        # Webhook evaluators: the user's own address, and the platform's hook service.
        (False, "agenta:custom:hook:v0", "http://tenant/hook", {}, False),
        (False, "agenta:custom:hook:v0", None, {}, False),
        (False, "agenta:builtin:auto_webhook_test:v0", None, {}, False),
        (False, "agent", None, _EMBED, True),
        (False, "agent", None, {"agent": _EMBED}, True),
        (False, "agent", None, {"agent": {"sandbox": _EMBED}}, True),
        (False, "agent", None, {"sandbox": {"kind": "@ag.embed[config]"}}, True),
        (
            False,
            "chat",
            "http://services/base/agent/v0",
            {"sandbox": {"kind": "daytona"}},
            False,
        ),
        (False, "agent", None, {"skills": [_EMBED]}, False),
        (True, "chat", "http://services/base/agent/v0", {"sandbox": _EMBED}, False),
    ],
)
async def test_prepare_invoke_sandbox_target(
    prelude, monkeypatch, allowed, uri, url, parameters, refused
):
    await _check_sandbox_policy(
        prelude,
        monkeypatch,
        allowed,
        uri,
        {},
        parameters,
        "daytona",
        "local",
        refused,
        url,
    )


async def _check_sandbox_policy(
    prelude,
    monkeypatch,
    allowed,
    uri,
    parameters,
    inline,
    default_provider,
    code_runner,
    refused,
    url=None,
):
    env = workflows_service_module.env
    monkeypatch.setattr(env.agenta, "services_url", "http://services/base")
    monkeypatch.setattr(env.agenta, "unsandboxed_code_allowed", allowed)
    monkeypatch.setattr(env.runner, "default_sandbox_provider", default_provider)
    monkeypatch.setattr(env.agenta.services.code, "sandbox_runner", code_runner)
    sign = AsyncMock(return_value="token")
    monkeypatch.setattr(workflows_service_module, "sign_secret_token", sign)
    prelude.service._get_revision_data = lambda request: SimpleNamespace(
        uri=uri, parameters=parameters, url=url
    )
    envelope = make_envelope(
        project_id=prelude.project_id, organization_id=prelude.organization_id
    )
    invoke = prelude.service._prepare_invoke(
        project_id=prelude.project_id,
        user_id=envelope.authority.principal.id,
        request=SimpleNamespace(
            session_id=None,
            meta={},
            data=SimpleNamespace(revision=None, parameters=inline),
        ),
        envelope=envelope,
        run_deadline=None,
    )
    if refused:
        with pytest.raises(workflows_service_module.WorkflowSandboxRefused) as error:
            await invoke
        assert str(error.value) == (
            "This cannot run on this deployment. "
            "Ask your deployment operator to check the sandbox settings."
        )
        sign.assert_not_awaited()
    else:
        credentials, _ = await invoke
        assert credentials == "Secret token"


async def test_prepare_invoke_starts_a_run_credential_deadline(prelude):
    envelope = make_envelope(
        project_id=prelude.project_id, organization_id=prelude.organization_id
    )
    credentials, _ = await prelude.service._prepare_invoke(
        project_id=prelude.project_id,
        user_id=envelope.authority.principal.id,
        request=SimpleNamespace(session_id=None, meta={}),
        envelope=envelope,
        run_deadline=None,
    )
    claims = _claims(credentials)
    assert (
        claims["run_deadline_at"] == claims["iat"] + env.run_credential.deadline_seconds
    )


@pytest.mark.parametrize("key_id", [None, "secret-token-1"])
async def test_prepare_invoke_keeps_the_deadline_and_key_of_a_parent_run(
    prelude, key_id
):
    envelope = make_envelope(
        project_id=prelude.project_id, organization_id=prelude.organization_id
    )
    credentials, _ = await prelude.service._prepare_invoke(
        project_id=prelude.project_id,
        user_id=envelope.authority.principal.id,
        request=SimpleNamespace(session_id=None, meta={}),
        envelope=envelope,
        run_deadline=RunDeadline(at=2_000_000_000, signing_key_id=key_id),
    )
    assert _claims(credentials)["run_deadline_at"] == 2_000_000_000
    header = get_unverified_header(credentials.removeprefix("Secret "))
    assert header.get("kid") == key_id


async def _resume_after_an_approval(prelude, **context) -> AsyncMock:
    """Answer an approval on the worker path that has no `dispatch_fn`, up to the call to
    the service. `context` is what the stored envelope holds."""
    envelope = make_envelope(
        project_id=prelude.project_id, organization_id=prelude.organization_id
    )
    envelope = envelope.model_copy(
        update={"context": envelope.context.model_copy(update=context)}
    )
    interaction = SessionInteraction(
        run_envelope=envelope_from_json(data=envelope_to_json(envelope=envelope)),
        id=uuid4(),
        project_id=prelude.project_id,
        session_id="session-1",
        token="token-1",
        kind=SessionInteractionKind.user_input,
        status=SessionInteractionStatus.pending,
        data=SessionInteractionData(references={"workflow": Reference(slug="wf-1")}),
    )
    post = AsyncMock(return_value=(SimpleNamespace(status_code=200, headers={}), {}))
    prelude.service._post_service_json = post
    prelude.service._resume_pending_session_continuation = AsyncMock(return_value=False)
    dispatcher = InteractionsDispatcher(
        workflows_service=prelude.service,
        interactions_service=SimpleNamespace(
            fetch_interaction=AsyncMock(return_value=interaction)
        ),
        run_admission=NoopRunAdmission(),
    )
    await dispatcher.respond(
        project_id=prelude.project_id,
        user_id=envelope.authority.principal.id,
        interaction_id=interaction.id,
        answer={"reply": "yes"},
        approved_by=any_approval(),
    )
    return post


@pytest.mark.parametrize(
    ("key_id", "key"), [(None, SECRET_KEY), ("secret-token-1", TOKEN_KEY)]
)
async def test_a_resume_on_the_worker_keeps_the_deadline_and_key_of_the_parent_run(
    prelude, monkeypatch, key_id, key
):
    monkeypatch.setattr(auth_module, "_SECRET_TOKEN_KEY", TOKEN_KEY)

    post = await _resume_after_an_approval(
        prelude,
        parent_run_deadline_at=2_000_000_000,
        parent_run_signing_key_id=key_id,
    )

    credentials = post.await_args.kwargs["credentials"]
    assert _claims(credentials, key=key)["run_deadline_at"] == 2_000_000_000
    header = get_unverified_header(credentials.removeprefix("Secret "))
    assert header.get("kid") == key_id


@pytest.mark.parametrize("key_id", [None, "secret-token-1"])
async def test_a_resume_on_the_worker_is_refused_after_the_parent_deadline(
    prelude, key_id
):
    with pytest.raises(UnauthorizedException):
        await _resume_after_an_approval(
            prelude, parent_run_deadline_at=1, parent_run_signing_key_id=key_id
        )
    prelude.service._post_service_json.assert_not_awaited()


async def test_a_resume_on_the_worker_without_a_parent_run_is_a_first_mint(
    prelude, monkeypatch
):
    monkeypatch.setattr(auth_module, "_SECRET_TOKEN_KEY", TOKEN_KEY)

    post = await _resume_after_an_approval(prelude)

    credentials = post.await_args.kwargs["credentials"]
    claims = _claims(credentials, key=TOKEN_KEY)
    assert (
        claims["run_deadline_at"] == claims["iat"] + env.run_credential.deadline_seconds
    )
    header = get_unverified_header(credentials.removeprefix("Secret "))
    assert header["kid"] == "secret-token-1"


async def test_expired_parent_refuses_detached_start_before_dispatch(prelude):
    envelope = make_envelope(
        project_id=prelude.project_id,
        organization_id=prelude.organization_id,
        origin="calling_session",
        origin_id="parent",
    )
    envelope = envelope.model_copy(
        update={
            "context": envelope.context.model_copy(update={"parent_run_deadline_at": 1})
        }
    )
    prelude.service._stream_service_started = AsyncMock()
    with pytest.raises(ParentRunExpired):
        await prelude.service.invoke_workflow_detached(
            project_id=prelude.project_id,
            user_id=envelope.authority.principal.id,
            request=SimpleNamespace(session_id=None, meta={}),
            envelope=envelope,
        )
    prelude.service._stream_service_started.assert_not_awaited()


@pytest.mark.parametrize("connection", ["owner", "other", "former_owner"])
async def test_worker_binds_private_agent_and_session_only_for_owner_connection(
    prelude, monkeypatch, connection
):
    import oss.src.core.access.service as access_module

    world = SharingWorld()
    owner = world.add_member(uuid4())
    creator = world.add_member(uuid4()) if connection == "other" else owner
    linked_user_id = None
    if connection == "former_owner":
        linked_user_id = world.add_member(uuid4())
        world.remove_member(owner)
    principals = InMemoryPrincipalsDAO()
    binding = principals.installation(
        project_id=world.project_id, created_by_id=creator
    )
    access = access_module.AccessService(
        memberships=world.service._memberships,
        rbac_entitlement=RecordingRbac(),
        principals=principals,
        resource_policy=world.service,
    )
    monkeypatch.setattr(access_module, "_access_service", access)
    workflows_service_module.get_project_by_id.return_value.organization_id = (
        world.organization_id
    )
    private = AccessPolicy(visibility=Visibility.PRIVATE, owner_user_id=owner)
    agent = world.dao.add_agent(project_id=world.project_id, policy=private)
    session = world.add_session(policy=private, channel_binding_id=binding.id)
    envelope = make_envelope(
        kind="installation",
        principal_id=binding.id,
        linked_user_id=linked_user_id,
        origin="installation",
        project_id=world.project_id,
        organization_id=world.organization_id,
    )

    assert get_request_memo() is None
    credentials, _ = await prelude.service._prepare_invoke(
        project_id=world.project_id,
        user_id=creator,
        request=SimpleNamespace(meta={}, session_id=session.session_id),
        envelope=envelope,
        admitted_agent_id=agent,
        run_deadline=None,
    )
    assert get_request_memo() is None
    claims = _claims(credentials)
    assert claims.get("run_agent_id") == (str(agent) if connection == "owner" else None)
    assert claims.get("run_session_id") == (
        session.session_id if connection == "owner" else None
    )


async def test_worker_discards_memo_after_failed_agent_check(
    prelude, monkeypatch, _allowing_access_service
):
    decide = _allowing_access_service.decide
    memos = []

    async def fail_once(**kwargs):
        memo = get_request_memo()
        assert memo is not None
        memos.append(memo)
        if len(memos) == 1:
            raise RuntimeError("agent check failed")
        return await decide(**kwargs)

    monkeypatch.setattr(_allowing_access_service, "decide", fail_once)
    agent = uuid4()
    resolved = AsyncMock(return_value=agent)
    references = {"workflow": {"id": str(agent)}}
    with pytest.raises(RuntimeError, match="agent check failed"):
        await _claim_of(prelude, references=references, resolved=resolved)
    assert get_request_memo() is None

    claim = await _claim_of(prelude, references=references, resolved=resolved)
    assert claim == str(agent)
    assert memos[1] is not memos[0]
    assert get_request_memo() is None
