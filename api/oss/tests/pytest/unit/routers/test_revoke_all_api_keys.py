"""Revoke all API keys: of the signed-in account (`POST /keys/revoke-all`), and of an
organization by its owner (`POST /organizations/{organization_id}/keys/revoke-all`).

Each revoke writes a refusal into the cached state of each key before the delete
commits, so the keys stop working at once, and writes one audit line, also when it is
refused. When the refusals cannot be written, nothing is deleted.
"""

import asyncio
from contextlib import asynccontextmanager
from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi import HTTPException
from starlette.requests import Request

import oss.src.routers.organization_router as organization_router
from oss.src.core.access.dtos import (
    PrincipalKind,
    PrincipalRef,
    RequestCredentialKind,
)
from oss.src.apis.fastapi.accounts.router import PlatformAdminAccountsRouter
from oss.src.apis.fastapi.service_accounts.router import ServiceAccountsRouter
from oss.src.apis.fastapi.shared import api_key_audit
from oss.src.core.access import api_keys as api_keys_module, service as access_service
from oss.src.core.access.api_keys import ApiKeyStatesUnavailable
from oss.src.routers import api_key_router, projects_router
from oss.src.services import api_key_service
from oss.src.utils import caching
from oss.src.utils.cancellation import finishes_before_cancel


class _Log:
    def __init__(self):
        self.lines = []

    def __getattr__(self, level):
        def write(message, *args, **fields):
            self.lines.append((level, message, fields))

        return write


def _request(
    *,
    kind=PrincipalKind.HUMAN,
    credential=RequestCredentialKind.BEARER_SESSION,
    user_id=None,
):
    request = Request(
        {
            "type": "http",
            "method": "POST",
            "path": "/keys/revoke-all",
            "headers": [],
            "query_string": b"",
            "scheme": "http",
            "server": ("testserver", 80),
            "root_path": "",
            "client": ("192.0.2.7", 4444),
        }
    )
    user_id = user_id or uuid4()
    request.state.principal = PrincipalRef(kind=kind, id=user_id)
    request.state.credential_kind = credential
    request.state.user_id = str(user_id)
    request.state.project_id = str(uuid4())
    return request


@pytest.fixture
def log(monkeypatch):
    recorder = _Log()
    monkeypatch.setattr(api_key_audit, "log", recorder)
    return recorder


@pytest.fixture
def revokes(monkeypatch):
    calls = []

    async def _user(*, user_id):
        calls.append(("user", user_id))
        return 3

    async def _organization(*, organization_id):
        calls.append(("organization", organization_id))
        return 7

    monkeypatch.setattr(api_key_service, "revoke_api_keys_of_user", _user)
    monkeypatch.setattr(
        api_key_service, "revoke_api_keys_of_organization", _organization
    )
    return calls


# --- user ---------------------------------------------------------------------- #


async def test_a_person_revokes_all_their_keys(revokes, log):
    request = _request()

    response = await api_key_router.revoke_all_api_keys(request)

    assert response.count == 3
    assert revokes == [("user", request.state.user_id)]
    ((level, message, fields),) = log.lines
    assert message == "[access] api keys revoked"
    assert fields["owner_kind"] == "user"
    assert fields["revoked_count"] == 3
    assert fields["user_id"] == request.state.user_id
    # The access line's name for a browser session.
    assert fields["credential_kind"] == "session"
    assert fields["peer_ip"] == "192.0.2.7"


@pytest.mark.parametrize(
    "kind,credential,logged_kind",
    [
        (PrincipalKind.HUMAN, RequestCredentialKind.RUN_CREDENTIAL, "run_credential"),
        (PrincipalKind.SERVICE_ACCOUNT, RequestCredentialKind.API_KEY, "service_key"),
        (PrincipalKind.API_KEY, RequestCredentialKind.API_KEY, "api_key"),
    ],
)
async def test_only_a_person_revokes_all_their_keys(
    revokes, log, kind, credential, logged_kind
):
    with pytest.raises(HTTPException) as error:
        await api_key_router.revoke_all_api_keys(
            _request(kind=kind, credential=credential)
        )

    assert error.value.status_code == 403
    assert revokes == []
    ((level, message, fields),) = log.lines
    assert (level, message) == ("warning", "[access] api keys revoke refused")
    assert fields["refusal"] == "not_a_person"
    assert fields["credential_kind"] == logged_kind


# --- organization -------------------------------------------------------------- #


@pytest.fixture
def organization(monkeypatch):
    """An organization and its owner, read by the route's real owner check."""

    owner_id = uuid4()
    organization = SimpleNamespace(id=uuid4(), owner_id=owner_id)
    person = {"value": True}

    async def _get_organization_by_id(organization_id):
        if str(organization_id) == str(organization.id):
            return organization
        return None

    async def _check_organization_write():
        return person["value"]

    monkeypatch.setattr(
        organization_router.db_manager,
        "get_organization_by_id",
        _get_organization_by_id,
    )
    monkeypatch.setattr(
        organization_router, "check_organization_write", _check_organization_write
    )
    return SimpleNamespace(id=organization.id, owner_id=owner_id, person=person)


async def test_the_owner_revokes_all_keys_of_the_organization(
    revokes, log, organization
):
    request = _request(user_id=organization.owner_id)

    response = await organization_router.revoke_all_organization_api_keys(
        request=request, organization_id=organization.id
    )

    assert response.count == 7
    assert revokes == [("organization", str(organization.id))]
    ((_, message, fields),) = log.lines
    assert message == "[access] api keys revoked"
    assert fields["owner_kind"] == "organization"
    assert fields["organization_id"] == str(organization.id)
    assert fields["revoked_count"] == 7


async def test_a_member_cannot_revoke_the_organization_keys(revokes, log, organization):
    response = await organization_router.revoke_all_organization_api_keys(
        request=_request(), organization_id=organization.id
    )

    assert response.status_code == 403
    assert revokes == []
    ((_, message, fields),) = log.lines
    assert message == "[access] api keys revoke refused"
    assert fields["refusal"] == "not_the_owner"
    assert fields["organization_id"] == str(organization.id)


async def test_the_owner_of_another_organization_cannot_revoke_its_keys(
    revokes, log, organization
):
    response = await organization_router.revoke_all_organization_api_keys(
        request=_request(user_id=organization.owner_id), organization_id=uuid4()
    )

    assert response.status_code == 403
    assert revokes == []


async def test_the_owner_needs_a_person_credential(revokes, log, organization):
    organization.person["value"] = False

    response = await organization_router.revoke_all_organization_api_keys(
        request=_request(user_id=organization.owner_id),
        organization_id=organization.id,
    )

    assert response.status_code == 403
    assert revokes == []
    assert log.lines[0][2]["refusal"] == "not_a_person"


# --- service: refusals written before the delete commits ---------------------- #


class _Session:
    def __init__(self):
        self.committed = False
        self.rolled_back = False

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False

    async def flush(self):
        pass

    async def commit(self):
        self.committed = True

    async def rollback(self):
        self.rolled_back = True


_SERVICES = [
    ("revoke_api_keys_of_user", "delete_api_keys_of_user", "user_id"),
    (
        "revoke_api_keys_of_organization",
        "delete_api_keys_of_organization",
        "organization_id",
    ),
]


def _service_world(monkeypatch, dao_name, *, fail_on=None, commit_fails=False):
    world = SimpleNamespace(
        session=_Session(),
        deleted=[(uuid4(), "aaaa.hash1"), (uuid4(), "bbbb.hash2")],
        denied=[],
        rewritten=[],
        invalidated=[],
    )
    if commit_fails:

        async def _commit():
            raise RuntimeError("commit failed")

        world.session.commit = _commit

    async def _delete(session_, **kwargs):
        return world.deleted

    async def _deny(*, hashed_keys, attempt=None):
        if world.session.committed:  # the rewrite after the commit
            world.rewritten.extend(hashed_keys)
            return True
        for key in hashed_keys:
            if key == fail_on:
                return False
            world.denied.append(key)
        return True

    async def _undo(*, hashed_keys, attempt):
        assert world.session.rolled_back
        world.denied.clear()

    monkeypatch.setattr(api_keys_module, "undo_api_key_refusals", _undo)

    async def _invalidate(*, principals, source):
        assert world.session.committed
        world.invalidated.extend(principals)
        return True

    monkeypatch.setattr(
        api_key_service,
        "get_transactions_engine",
        lambda: SimpleNamespace(session=lambda: world.session),
    )
    monkeypatch.setattr(api_key_service, dao_name, _delete)
    monkeypatch.setattr(api_keys_module, "deny_api_key_states", _deny)
    monkeypatch.setattr(access_service, "deny_api_key_states", _deny)
    monkeypatch.setattr(
        api_key_service, "invalidate_principals_after_write", _invalidate
    )
    return world


@pytest.mark.parametrize("service_name,dao_name,arg", _SERVICES)
async def test_revoke_refuses_every_deleted_key_before_the_commit(
    monkeypatch, service_name, dao_name, arg
):
    world = _service_world(monkeypatch, dao_name)

    count = await getattr(api_key_service, service_name)(**{arg: str(uuid4())})

    assert count == 2
    assert world.denied == ["aaaa.hash1", "bbbb.hash2"]
    assert world.rewritten == ["aaaa.hash1", "bbbb.hash2"]
    assert world.session.committed
    assert world.invalidated == [
        PrincipalRef(kind=PrincipalKind.API_KEY, id=key_id)
        for key_id, _ in world.deleted
    ]


@pytest.mark.parametrize("service_name,dao_name,arg", _SERVICES)
async def test_revoke_deletes_nothing_when_a_refusal_cannot_be_written(
    monkeypatch, service_name, dao_name, arg
):
    world = _service_world(monkeypatch, dao_name, fail_on="bbbb.hash2")

    with pytest.raises(ApiKeyStatesUnavailable):
        await getattr(api_key_service, service_name)(**{arg: str(uuid4())})

    assert world.session.rolled_back and not world.session.committed
    assert world.denied == []
    assert world.invalidated == []


async def test_a_failed_commit_keeps_the_refusals(monkeypatch):
    """The commit may have reached the database: the keys stay refused."""

    world = _service_world(monkeypatch, "delete_api_keys_of_user", commit_fails=True)

    with pytest.raises(RuntimeError):
        await api_key_service.revoke_api_keys_of_user(user_id=str(uuid4()))

    assert world.session.rolled_back
    assert world.denied == ["aaaa.hash1", "bbbb.hash2"]
    assert world.invalidated == []


async def test_the_route_answers_503_when_nothing_was_revoked(log, monkeypatch):
    async def _unavailable(*, user_id):
        raise ApiKeyStatesUnavailable()

    monkeypatch.setattr(api_key_service, "revoke_api_keys_of_user", _unavailable)

    response = await api_key_router.revoke_all_api_keys(_request())

    assert response.status_code == 503
    ((_, message, fields),) = log.lines
    assert message == "[access] api keys revoke refused"
    assert fields["refusal"] == "cache_unavailable"


@pytest.mark.parametrize("failure", [None, "command", "missing", "timeout", "deadline"])
async def test_bulk_refusals_use_checked_bounded_pipelines(monkeypatch, failure):
    session = _Session()
    batches = []
    cache = {}
    newer = {}
    size = caching.AGENTA_CACHE_WRITE_BATCH_SIZE
    keys = [f"key-{i}" for i in range(10_001)]

    @asynccontextmanager
    async def pipeline(*, transaction):
        assert transaction is False
        names = []

        def write(name, payload, *, px):
            assert caching._deserialize(payload)["deny"] is True
            cache[name] = payload
            assert px == caching.AGENTA_CACHE_TTL * 1000
            names.append(name)

        def compare_delete(script, count, name, payload):
            assert session.rolled_back and count == 1
            if not newer:
                newer[name] = cache[name] = caching._serialize(
                    {"deny": True, "attempt": "other"}
                )
            if cache.get(name) == payload:
                del cache[name]

        async def execute(*, raise_on_error=True):
            if session.rolled_back:
                return []
            assert raise_on_error is False
            batches.append((session.committed, len(names)))
            results = [True] * len(names)
            if len(batches) == 2:
                if failure == "command":
                    results[1] = RuntimeError()
                elif failure == "missing":
                    results.pop()
                elif failure == "timeout":
                    raise TimeoutError()
            return results

        yield SimpleNamespace(set=write, eval=compare_delete, execute=execute)

    monkeypatch.setattr(caching.env.agenta.api.caching, "enabled", True)
    monkeypatch.setattr(caching, "_cache_engine", SimpleNamespace(pipeline=pipeline))
    if failure == "deadline":
        monkeypatch.setattr(api_keys_module, "_REFUSAL_COMMIT_BUDGET_SECONDS", -1)
    delete = api_keys_module.commit_key_delete(session, hashed_keys=keys)
    if failure:
        with pytest.raises(ApiKeyStatesUnavailable):
            await delete
        assert session.rolled_back and not session.committed
        assert len(batches) >= 2
        assert cache == newer and len(newer) == 1
    else:
        await delete
        assert session.committed
        sizes = [size] * (len(keys) // size) + [len(keys) % size]
        assert batches == [(committed, n) for committed in (False, True) for n in sizes]


# --- a rollback that fails, and a cancelled request --------------------------- #


async def test_a_failed_rollback_still_removes_the_refusals(monkeypatch):
    session = _Session()
    undone = []

    async def _not_written(*, hashed_keys, attempt=None):
        return False

    async def _failed_rollback():
        raise RuntimeError("connection lost")

    async def _undo(*, hashed_keys, attempt):
        undone.extend(hashed_keys)

    session.rollback = _failed_rollback
    monkeypatch.setattr(api_keys_module, "deny_api_key_states", _not_written)
    monkeypatch.setattr(api_keys_module, "undo_api_key_refusals", _undo)

    with pytest.raises(RuntimeError, match="connection lost"):
        await api_keys_module.commit_key_delete(session, hashed_keys=["a.1", "b.2"])

    assert undone == ["a.1", "b.2"]


@pytest.mark.parametrize("unavailable", [False, True])
@pytest.mark.parametrize("owner_kind", ["user", "organization"])
async def test_a_cancelled_revoke_ends_first_and_writes_its_audit_line(
    owner_kind, unavailable, log, organization, monkeypatch
):
    started, release = asyncio.Event(), asyncio.Event()

    async def _slow_revoke(**kwargs):
        started.set()
        await release.wait()
        if unavailable:
            raise ApiKeyStatesUnavailable()
        return 3

    monkeypatch.setattr(
        api_key_service, f"revoke_api_keys_of_{owner_kind}", _slow_revoke
    )
    request = _request(user_id=organization.owner_id)
    call = asyncio.create_task(
        api_key_router.revoke_all_api_keys(request)
        if owner_kind == "user"
        else organization_router.revoke_all_organization_api_keys(
            request=request, organization_id=organization.id
        )
    )
    await started.wait()
    for _ in range(2):
        call.cancel()
        await asyncio.sleep(0)
    assert not call.done()
    release.set()
    with pytest.raises(asyncio.CancelledError):
        await call

    [(_, message, fields)] = log.lines
    assert fields["owner_kind"] == owner_kind
    if unavailable:
        assert message == "[access] api keys revoke refused"
        assert fields["refusal"] == "cache_unavailable"
    else:
        assert message == "[access] api keys revoked"
        assert fields["revoked_count"] == 3


def test_every_route_that_deletes_keys_ends_before_a_cancellation():
    marker = finishes_before_cancel()(_request).__code__
    for route in (
        api_key_router.delete_api_key,
        api_key_router.revoke_all_api_keys,
        organization_router.delete_organization,
        organization_router.revoke_all_organization_api_keys,
        projects_router.delete_project,
        PlatformAdminAccountsRouter.delete_organization,
        PlatformAdminAccountsRouter.delete_project,
        PlatformAdminAccountsRouter.delete_api_key,
        ServiceAccountsRouter.delete_service_account,
        ServiceAccountsRouter.delete_service_account_key,
    ):
        assert route.__code__ is marker, route
