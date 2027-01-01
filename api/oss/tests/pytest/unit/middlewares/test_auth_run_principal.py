"""The auth middleware sets the request principal (M2): `request.state.principal`,
`.authority`, `.credential_kind`, `.run_envelope`, and the `RequestAccess` context."""

from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from fastapi import HTTPException
from jwt import encode
from starlette.requests import Request
from starlette.responses import JSONResponse

import oss.src.core.access.api_keys as api_keys_module
import oss.src.core.memberships.service as memberships_module
from oss.src.core.access.context import get_request_access
from oss.src.core.access.dtos import (
    PrincipalKind,
    PrincipalRef,
    RequestCredentialKind,
    RunOrigin,
)
from oss.src.core.access.principals import envelope_to_claims
from oss.src.core.memberships.dtos import MembershipPolicy
from oss.src.core.memberships.service import MembershipsService
from oss.src.middlewares import auth
from oss.tests.pytest.utils.cache import FakeCache
from oss.tests.pytest.utils.memberships import InMemoryMembershipsDAO, make_summary
from oss.tests.pytest.utils.principals import make_envelope


SECRET_KEY = "unit-test-secret-key-with-32-bytes"


def _request(path="/projects/", headers=None) -> Request:
    return Request(
        {
            "type": "http",
            "method": "GET",
            "path": path,
            "headers": [
                (k.lower().encode(), v.encode()) for k, v in (headers or {}).items()
            ],
            "query_string": b"",
            "scheme": "http",
            "server": ("testserver", 80),
            "root_path": "",
        }
    )


@pytest.fixture
def cache(monkeypatch):
    fake = FakeCache().install(monkeypatch, auth, memberships_module, api_keys_module)
    monkeypatch.setattr(auth, "_SECRET_KEY", SECRET_KEY)
    monkeypatch.setattr(auth, "_SECRET_TOKEN_KEY", SECRET_KEY)
    return fake


# -- Bearer -------------------------------------------------------------------------


@pytest.fixture
def bearer_world(monkeypatch, cache):
    user = uuid4()
    dao = InMemoryMembershipsDAO()
    project = dao.add_project(make_summary())
    dao.add_organization_member(
        organization_id=project.organization_id, user_id=user, role="editor"
    )
    monkeypatch.setattr(
        memberships_module,
        "_memberships_service",
        MembershipsService(
            memberships_dao=dao, policy=MembershipPolicy.ORGANIZATION_WIDE
        ),
    )

    async def _get_session(request):
        return SimpleNamespace(
            get_user_id=lambda: "supertokens-user",
            get_handle=lambda: "session-handle",
            get_access_token_payload=lambda: {},
        )

    async def _project(project_id):
        return SimpleNamespace(
            id=project.project_id,
            organization_id=project.organization_id,
            organization=SimpleNamespace(name="Org"),
        )

    async def _oldest_organization(*, user_id):
        return str(project.organization_id)

    async def _default_project(workspace_id):
        return str(project.project_id)

    monkeypatch.setattr(auth, "get_session", _get_session)
    monkeypatch.setattr(auth.db_manager, "get_project_by_id", _project)
    monkeypatch.setattr(
        auth.db_manager, "fetch_oldest_organization_id", _oldest_organization
    )
    monkeypatch.setattr(
        auth.db_manager, "get_default_project_id_from_workspace", _default_project
    )

    async def _fetch_default_project(*, organization_id):
        return auth.db_manager.DefaultProjectRef(
            project_id=project.project_id,
            project_organization_id=project.organization_id,
        )

    monkeypatch.setattr(
        auth.db_manager, "fetch_default_project", _fetch_default_project
    )
    # The SuperTokens user lookup is cached; prefill it.
    cache.store[_supertokens_name()] = auth_serialize(
        {
            "user_id": str(user),
            "session_user_id": "supertokens-user",
            "user_email": "m@test.agenta.ai",
        }
    )
    return SimpleNamespace(user=user, project=project)


def _supertokens_name():
    from oss.src.utils import caching

    return caching._pack(
        namespace="get_supertokens_user_by_id",
        user_id="supertokens-user",
        key={"session_user_id": "supertokens-user"},
    )


def auth_serialize(value):
    from oss.src.utils import caching

    return caching._serialize(value)


async def test_bearer_sets_human_state(bearer_world, cache, monkeypatch):
    request = _request()
    await auth.verify_bearer_token(request=request, bearer_token="t")

    user = bearer_world.user
    assert request.state.principal == PrincipalRef(kind=PrincipalKind.HUMAN, id=user)
    assert request.state.credential_kind == RequestCredentialKind.BEARER_SESSION
    assert request.state.run_envelope is None
    assert request.state.authority.principal == request.state.principal
    assert request.state.authority.project_id == bearer_world.project.project_id
    assert request.state.authority.organization_id == (
        bearer_world.project.organization_id
    )
    # The cached state carries the principal.
    [name] = cache.names("verify_bearer_token")
    from oss.src.utils import caching

    stored = caching._deserialize(cache.store[name])
    assert stored["principal"] == {"kind": "human", "id": str(user)}
    assert "credentials" not in stored
    assert "user_email" not in stored
    stored["user_email"] = "previous@test.agenta.ai"
    cache.store[name] = caching._serialize(stored)
    monkeypatch.setattr(auth, "sign_secret_token", AsyncMock(return_value="fresh"))
    cached = _request()
    await auth.verify_bearer_token(request=cached, bearer_token="t")
    assert cached.state.credentials == "Secret fresh"
    assert cached.state.user_email == "m@test.agenta.ai"
    assert (
        auth.sign_secret_token.await_args.kwargs["user_email"]
        == cached.state.user_email
    )
    assert cached.state.authority == request.state.authority


async def test_cached_bearer_state_without_principal_is_a_miss(bearer_world, cache):
    request = _request()
    await auth.verify_bearer_token(request=request, bearer_token="t")
    [name] = cache.names("verify_bearer_token")
    from oss.src.utils import caching

    old = caching._deserialize(cache.store[name])
    old.pop("principal")
    cache.store[name] = caching._serialize(old)  # what an M1 pod cached

    again = _request()
    await auth.verify_bearer_token(request=again, bearer_token="t")
    assert again.state.principal.kind == PrincipalKind.HUMAN
    assert "principal" in caching._deserialize(cache.store[name])


# -- ApiKey -------------------------------------------------------------------------


def _api_key_world(
    monkeypatch, *, user, service_account_id=None, expires_at=None, is_personal=True
):
    key_id, project_id, organization_id = uuid4(), uuid4(), uuid4()
    calls = []

    async def _use_api_key(key):
        calls.append(key)
        return SimpleNamespace(
            id=key_id,
            project_id=project_id,
            created_by_id=uuid4() if user is None else user,
            service_account_id=service_account_id,
            is_personal=is_personal and service_account_id is None,
            expiration_date=expires_at,
            user=None if user is None else SimpleNamespace(email="k@test.agenta.ai"),
        )

    async def _project(project_id):
        return SimpleNamespace(
            workspace_id=uuid4(),
            organization_id=organization_id,
            organization=SimpleNamespace(name="Org"),
        )

    monkeypatch.setattr(auth.api_key_service, "use_api_key", _use_api_key)
    monkeypatch.setattr(auth.db_manager, "get_project_by_id", _project)
    return SimpleNamespace(
        key_id=key_id,
        project_id=project_id,
        organization_id=organization_id,
        calls=calls,
    )


async def test_personal_key_acts_as_its_user(monkeypatch, cache):
    creator = uuid4()
    world = _api_key_world(monkeypatch, user=creator)
    request = _request()
    await auth.verify_apikey_token(request=request, apikey_token="k.secret")

    assert request.state.user_id == str(creator)
    assert request.state.user_email == "k@test.agenta.ai"
    assert request.state.principal == PrincipalRef(kind=PrincipalKind.HUMAN, id=creator)
    assert request.state.api_key_id == str(world.key_id)
    assert request.state.credential_kind == RequestCredentialKind.API_KEY
    assert request.state.authority.project_id == world.project_id

    # Warm: the cached state alone sets the same principal.
    again = _request()
    await auth.verify_apikey_token(request=again, apikey_token="k.secret")
    assert again.state.principal == request.state.principal
    assert again.state.api_key_id == str(world.key_id)
    assert world.calls == ["k.secret"]


async def test_service_key_acts_as_its_account(monkeypatch, cache):
    creator, account = uuid4(), uuid4()
    world = _api_key_world(monkeypatch, user=creator, service_account_id=account)
    request = _request()
    await auth.verify_apikey_token(request=request, apikey_token="k.secret")

    assert request.state.user_id == str(account)
    assert request.state.user_email is None
    assert request.state.principal == PrincipalRef(
        kind=PrincipalKind.SERVICE_ACCOUNT, id=account
    )
    assert request.state.api_key_id == str(world.key_id)
    # No record in the memo: the decision reads the account's record.
    assert getattr(request.state, "principal_record", None) is None


async def test_legacy_key_acts_as_before(monkeypatch, cache):
    """A key with no service account that new code did not mark personal (made before
    this release, or by an old pod during the rollout): principal `(api_key, K)`, its
    creator as `user_id`, no sender."""

    creator = uuid4()
    world = _api_key_world(monkeypatch, user=creator, is_personal=False)
    request = _request()
    await auth.verify_apikey_token(request=request, apikey_token="k.secret")

    assert request.state.principal == PrincipalRef(
        kind=PrincipalKind.API_KEY, id=world.key_id
    )
    assert request.state.user_id == str(creator)
    assert request.state.principal_record.acting_user_id == creator
    envelope = auth.request_run_envelope(request)
    assert envelope.sender is None
    assert envelope.context.origin_id == str(world.key_id)


async def test_service_key_works_when_its_creator_is_gone(monkeypatch, cache):
    account = uuid4()
    _api_key_world(monkeypatch, user=None, service_account_id=account)
    request = _request()
    await auth.verify_apikey_token(request=request, apikey_token="k.secret")
    assert request.state.principal.id == account


async def test_key_state_is_cached_under_the_stored_hash(monkeypatch, cache):
    from oss.src.core.access.api_keys import (
        API_KEY_STATE_NAMESPACE,
        api_key_state_cache_key,
        deny_api_key_states,
        hashed_key_of_token,
    )
    from oss.src.utils import caching

    world = _api_key_world(monkeypatch, user=uuid4())
    await auth.verify_apikey_token(request=_request(), apikey_token="k.secret")
    hashed = hashed_key_of_token("k.secret")
    name = caching._pack(
        namespace=API_KEY_STATE_NAMESPACE, key=api_key_state_cache_key(hashed)
    )
    state = caching._deserialize(cache.store[name])
    assert "credentials" not in state
    assert "k.secret" not in repr(state)
    assert "principal" not in state
    cached = _request()
    await auth.verify_apikey_token(request=cached, apikey_token="k.secret")
    assert cached.state.credentials == "ApiKey k.secret"
    # The old namespace keyed by the raw token is not written any more.
    assert cache.names("verify_apikey_token") == []

    # A key delete replaces it with a refusal: the next request is refused without a
    # read of the key.
    await deny_api_key_states(hashed_keys=[hashed])
    assert cache.store[name] == caching._serialize({"deny": True})
    with pytest.raises(HTTPException) as refused:
        await auth.verify_apikey_token(request=_request(), apikey_token="k.secret")
    assert refused.value.status_code == 401
    assert len(world.calls) == 1


async def test_cached_state_of_an_expired_key_is_refused(monkeypatch, cache):
    from oss.src.utils.exceptions import UnauthorizedException

    soon = datetime.now(timezone.utc) + timedelta(seconds=1)
    _api_key_world(monkeypatch, user=uuid4(), expires_at=soon)
    await auth.verify_apikey_token(request=_request(), apikey_token="k.secret")

    monkeypatch.setattr(
        auth,
        "_api_key_expired",
        lambda expires_at: expires_at is not None,
    )
    with pytest.raises(UnauthorizedException):
        await auth.verify_apikey_token(request=_request(), apikey_token="k.secret")


async def test_cached_api_key_state_with_legacy_credentials_is_a_miss(
    monkeypatch, cache
):
    from oss.src.core.access.api_keys import (
        API_KEY_STATE_NAMESPACE,
    )

    creator = uuid4()
    world = _api_key_world(monkeypatch, user=creator)
    await auth.verify_apikey_token(request=_request(), apikey_token="k.secret")
    [name] = cache.names(API_KEY_STATE_NAMESPACE)
    from oss.src.utils import caching

    old = caching._deserialize(cache.store[name])
    old["principal"] = old.pop("principal_ref")
    old["credentials"] = "ApiKey stale"
    cache.store[name] = caching._serialize(old)

    again = _request()
    await auth.verify_apikey_token(request=again, apikey_token="k.secret")
    assert again.state.principal.id == creator
    assert again.state.credentials == "ApiKey k.secret"
    assert "credentials" not in caching._deserialize(cache.store[name])
    assert len(world.calls) == 2

    await auth.verify_apikey_token(request=_request(), apikey_token="k.secret")
    assert len(world.calls) == 2  # the refreshed entry answers


async def test_a_cold_personal_key_request_reuses_the_user_row_for_its_decision(
    monkeypatch, cache
):
    """DB load M2-2: the creator row authentication just read becomes the principal
    record of this request, so a cold decision does not read `users` again."""

    creator = uuid4()
    _api_key_world(monkeypatch, user=creator)
    request = _request()
    await auth.verify_apikey_token(request=request, apikey_token="k.secret")

    record = request.state.principal_record
    assert record.principal == PrincipalRef(kind=PrincipalKind.HUMAN, id=creator)
    assert record.acting_user_id == creator
    assert record.is_active is True


async def test_api_key_whose_creator_is_missing_fails_as_today(monkeypatch, cache):
    """Today (measured on an M1 stack): 401
    {"detail": {"message": "Unauthorized"}} on every request, nothing cached."""

    from oss.src.core.access.api_keys import API_KEY_STATE_NAMESPACE

    _api_key_world(monkeypatch, user=None)

    async def _next(request):  # pragma: no cover - never reached
        return JSONResponse({"ok": True})

    for _ in range(2):
        response = await auth.auth_middleware(
            _request(headers={"Authorization": "ApiKey ghost.secret"}), _next
        )
        assert response.status_code == 401
        assert response.body == b'{"detail":{"message":"Unauthorized"}}'
    assert cache.names(API_KEY_STATE_NAMESPACE) == []


# -- Secret -------------------------------------------------------------------------


def _secret(*, envelope=None, project_id=None, organization_id=None, extra=None):
    now = datetime.now(timezone.utc)
    payload = {
        "user_id": str(uuid4()),
        "project_id": str(project_id or uuid4()),
        "workspace_id": str(uuid4()),
        "organization_id": str(organization_id or uuid4()),
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(minutes=5)).timestamp()),
    }
    if envelope is not None:
        payload.update(envelope_to_claims(envelope=envelope))
    payload.update(extra or {})
    return encode(payload=payload, key=SECRET_KEY, algorithm="HS256")


async def test_secret_with_principal_claim_sets_claim_principal(cache):
    project_id, organization_id = uuid4(), uuid4()
    envelope = make_envelope(
        kind="api_key",
        origin="api",
        origin_id="k1",
        sender=None,
        project_id=project_id,
        organization_id=organization_id,
        run_id="turn-1",
    )
    request = _request()
    await auth.verify_secret_token(
        request=request,
        secret_token=_secret(
            envelope=envelope, project_id=project_id, organization_id=organization_id
        ),
    )
    assert request.state.run_envelope == envelope
    assert request.state.principal == envelope.authority.principal
    assert request.state.authority == envelope.authority
    assert request.state.credential_kind == RequestCredentialKind.RUN_CREDENTIAL


async def test_secret_without_principal_is_401_missing_principal(cache):
    """A Secret minted by a pod before M2 carries no `principal` claim: refused, the
    run starts again."""
    from fastapi import HTTPException

    with pytest.raises(HTTPException) as error:
        await auth.verify_secret_token(request=_request(), secret_token=_secret())
    assert error.value.status_code == 401
    assert error.value.detail["code"] == "missing_principal"
    assert error.value.detail["next_step"] == "Start the run again."
    assert error.value.detail["retryable"] is False


@pytest.mark.parametrize("case", ["unknown_kind", "extra_key", "other_project"])
async def test_secret_with_bad_claims_is_invalid_token(case, cache):
    from fastapi import HTTPException

    project_id, organization_id = uuid4(), uuid4()
    envelope = make_envelope(project_id=project_id, organization_id=organization_id)
    claims = envelope_to_claims(envelope=envelope)
    if case == "unknown_kind":
        claims["principal"]["kind"] = "robot"
        token = _secret(
            project_id=project_id, organization_id=organization_id, extra=claims
        )
    elif case == "extra_key":
        claims["authority"]["surprise"] = 1
        token = _secret(
            project_id=project_id, organization_id=organization_id, extra=claims
        )
    else:
        token = _secret(
            envelope=envelope, project_id=uuid4(), organization_id=organization_id
        )

    with pytest.raises(HTTPException) as error:
        await auth.verify_secret_token(request=_request(), secret_token=token)
    assert error.value.status_code == 401
    assert auth._unauthorized_reason(error.value) == "invalid_token"


# -- RequestAccess and request_run_envelope -------------------------------------------


def _submit_request(host="localhost", **headers):
    request = _request("/api/sessions/streams/", headers={"Host": host, **headers})
    request.scope.update(method="POST", server=(host, 80))
    if host == "localhost":
        request.scope["client"] = ("127.0.0.1", 50000)
    return request


async def _deny_submit(request):
    async def _next(request):
        pytest.fail("Unauthenticated submission reached the handler")

    response = await auth.auth_middleware(request, _next)
    assert response.status_code == 401


async def _check_submit(request, *, user, project_id):
    async def _next(request):
        envelope = auth.request_run_envelope(request)
        assert envelope.authority.principal == PrincipalRef(
            kind=PrincipalKind.HUMAN, id=user
        )
        assert envelope.sender.user_id == user
        assert envelope.authority.project_id == project_id
        return JSONResponse({"ok": True})

    response = await auth.auth_middleware(request, _next)
    assert response.status_code == 200


async def test_localhost_submit_requires_credentials():
    await _deny_submit(_submit_request())


async def test_personal_key_submit_is_independent_of_remote_session_expiry(
    bearer_world, monkeypatch, cache
):
    flags = AsyncMock(return_value={})
    monkeypatch.setattr(auth.AuthService, "_get_organization_flags", flags)

    get_remote_session = auth.get_session

    async def session_for_origin(request):
        if request.url.hostname == "remote.example":
            return await get_remote_session(request)
        raise auth.TryRefreshTokenError("no local session")

    monkeypatch.setattr(auth, "get_session", session_for_origin)

    def remote():
        return _submit_request("remote.example", Cookie="sAccessToken=session")

    await _check_submit(
        remote(), user=bearer_world.user, project_id=bearer_world.project.project_id
    )
    assert cache.names("verify_bearer_token")

    creator = uuid4()
    key = _api_key_world(monkeypatch, user=creator)

    async def submit_with_key():
        await _check_submit(
            _submit_request(Authorization="ApiKey k.secret"),
            user=creator,
            project_id=key.project_id,
        )

    await submit_with_key()
    flags.return_value = {
        "allow_email": False,
        "allow_social": False,
        "allow_sso": False,
    }
    monkeypatch.setattr(
        auth.AuthService, "_is_organization_owner", AsyncMock(return_value=False)
    )
    blocked = await auth.auth_middleware(remote(), AsyncMock())
    assert blocked.status_code == 403
    assert b"AUTH_UPGRADE_REQUIRED" in blocked.body
    await submit_with_key()
    expired = AsyncMock(side_effect=auth.TryRefreshTokenError("expired"))
    monkeypatch.setattr(auth, "get_session", expired)
    request = remote()
    await _deny_submit(request)
    await submit_with_key()
    expired.assert_any_await(request)


async def test_revoked_personal_key_submit_cannot_fall_back_to_valid_session(
    bearer_world, monkeypatch, cache
):
    monkeypatch.setattr(
        auth.AuthService, "_get_organization_flags", AsyncMock(return_value={})
    )
    monkeypatch.setattr(
        "oss.src.core.auth.api_key_refusals.count_api_key_refusal",
        AsyncMock(return_value=None),
    )
    cookie = "sAccessToken=session"
    await _check_submit(
        _submit_request(Cookie=cookie),
        user=bearer_world.user,
        project_id=bearer_world.project.project_id,
    )
    creator = uuid4()
    key = _api_key_world(monkeypatch, user=creator)
    await _check_submit(
        _submit_request(Authorization="ApiKey k.secret"),
        user=creator,
        project_id=key.project_id,
    )
    await api_keys_module.deny_api_key_states(
        hashed_keys=[api_keys_module.hashed_key_of_token("k.secret")]
    )
    await _deny_submit(_submit_request(Authorization="ApiKey k.secret", Cookie=cookie))


async def test_request_access_reset_after_request(monkeypatch, cache):
    project_id, organization_id = uuid4(), uuid4()
    envelope = make_envelope(project_id=project_id, organization_id=organization_id)
    token = _secret(
        envelope=envelope, project_id=project_id, organization_id=organization_id
    )
    seen = []

    async def _next(request):
        seen.append(get_request_access())
        return JSONResponse({"ok": True})

    async def _policy(request):
        return None

    monkeypatch.setattr(auth, "_check_organization_policy", _policy)
    response = await auth.auth_middleware(
        _request(headers={"Authorization": f"Secret {token}"}), _next
    )
    assert response.status_code == 200
    [access] = seen
    assert access.principal == envelope.authority.principal
    assert access.credential_kind == RequestCredentialKind.RUN_CREDENTIAL
    assert access.envelope == envelope
    assert get_request_access() is None


async def test_request_run_envelope_for_each_credential(
    bearer_world, monkeypatch, cache
):
    request = _request()
    await auth.verify_bearer_token(request=request, bearer_token="t")
    web = auth.request_run_envelope(request)
    assert web.context.origin == RunOrigin.WEB
    assert web.sender.user_id == bearer_world.user

    creator = uuid4()
    world = _api_key_world(monkeypatch, user=creator)
    request = _request()
    await auth.verify_apikey_token(request=request, apikey_token="k.secret")
    api = auth.request_run_envelope(request)
    assert api.context.origin == RunOrigin.API
    assert api.context.origin_id == str(world.key_id)
    # A personal key: the user is the sender, so the user owns what it creates.
    assert api.sender.user_id == creator

    account = uuid4()
    world = _api_key_world(monkeypatch, user=uuid4(), service_account_id=account)
    request = _request()
    await auth.verify_apikey_token(request=request, apikey_token="k2.secret")
    service = auth.request_run_envelope(request)
    assert service.authority.principal.kind == PrincipalKind.SERVICE_ACCOUNT
    assert service.context.origin_id == str(world.key_id)
    assert service.sender is None

    project_id, organization_id = uuid4(), uuid4()
    envelope = make_envelope(project_id=project_id, organization_id=organization_id)
    request = _request()
    await auth.verify_secret_token(
        request=request,
        secret_token=_secret(
            envelope=envelope, project_id=project_id, organization_id=organization_id
        ),
    )
    assert auth.request_run_envelope(request) == envelope

    assert auth.request_run_envelope(_request()) is None


async def test_a_renewed_run_credential_is_named_by_its_envelope_run(cache):
    from datetime import datetime as _datetime

    from oss.src.middlewares.access_log import access_fields

    project_id, organization_id = uuid4(), uuid4()
    envelope = make_envelope(
        project_id=project_id, organization_id=organization_id, run_id="turn-7"
    )
    # A renewal mints the credential again from the verified envelope, with no
    # gateway run id.
    request = _request()
    await auth.verify_secret_token(
        request=request,
        secret_token=_secret(
            envelope=envelope, project_id=project_id, organization_id=organization_id
        ),
    )
    assert getattr(request.state, "gateway_run_id", None) is None

    fields = access_fields(
        scope=request.scope,
        status=200,
        started_at=_datetime.now(timezone.utc),
        duration_ms=1.0,
    )

    assert fields["credential_kind"] == "run_credential"
    assert fields["credential_id"] == "turn-7"


async def test_session_identity_with_same_suffix_is_a_miss(bearer_world, monkeypatch):
    other = "other-" + "supertokens-user"[-12:]
    session = SimpleNamespace(get_user_id=lambda: other, get_handle=lambda: "handle")
    monkeypatch.setattr(auth, "get_session", AsyncMock(return_value=session))
    lookup = AsyncMock(return_value=None)
    monkeypatch.setattr(auth, "get_supertokens_user_by_id", lookup)
    with pytest.raises(auth.UnauthorizedException):
        await auth.verify_bearer_token(request=_request(), bearer_token="t")
    lookup.assert_awaited_once_with(user_id=other)


async def test_wrong_identity_under_session_key_is_rechecked(
    bearer_world, cache, monkeypatch
):
    cache.store[_supertokens_name()] = auth_serialize(
        {
            "session_user_id": "different-user",
            "user_id": str(bearer_world.user),
            "user_email": "m@test.agenta.ai",
        }
    )
    lookup = AsyncMock(return_value=None)
    sign = AsyncMock()
    monkeypatch.setattr(auth, "get_supertokens_user_by_id", lookup)
    monkeypatch.setattr(auth, "sign_secret_token", sign)
    with pytest.raises(auth.UnauthorizedException):
        await auth.verify_bearer_token(request=_request(), bearer_token="t")
    lookup.assert_awaited_once_with(user_id="supertokens-user")
    sign.assert_not_awaited()


async def test_legacy_state_cleanup_preserves_concurrent_key_refusal(
    monkeypatch, cache
):
    from oss.src.utils import caching

    world = _api_key_world(monkeypatch, user=uuid4())
    await auth.verify_apikey_token(request=_request(), apikey_token="k.secret")
    [name] = cache.names(api_keys_module.API_KEY_STATE_NAMESPACE)
    old = caching._deserialize(cache.store[name])
    old["principal"] = old.pop("principal_ref")
    cache.store[name] = caching._serialize(old)

    async def revoke_before_cleanup(**kwargs):
        assert kwargs["value"] == old
        await api_keys_module.deny_api_key_states(
            hashed_keys=[api_keys_module.hashed_key_of_token("k.secret")]
        )
        await cache.delete_cache_many_if_equal(**kwargs)

    monkeypatch.setattr(auth, "delete_cache_many_if_equal", revoke_before_cleanup)
    # Simulate the in-flight database lookup still returning its earlier snapshot.
    await auth.verify_apikey_token(request=_request(), apikey_token="k.secret")
    assert caching._deserialize(cache.store[name]) == {"deny": True}
    assert len(world.calls) == 2
    with pytest.raises(HTTPException) as refused:
        await auth.verify_apikey_token(request=_request(), apikey_token="k.secret")
    assert refused.value.status_code == 401
    assert len(world.calls) == 2
