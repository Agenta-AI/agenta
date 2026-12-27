"""The key deletes: a personal key (`DELETE /keys/{key_prefix}`), a service account key
(`DELETE /service-accounts/{id}/keys/{key_id}`), a service account with its keys
(`DELETE /service-accounts/{id}`) and the admin route
(`DELETE /admin/simple/accounts/api-keys/{api_key_id}`).

Each delete writes a refusal into the cached state of the key before the commit, so the
key fails on the next request although a valid state was cached. When that write fails,
the delete rolls back, logs one audit line and the route answers 503: the key is not
deleted, and its refusal is removed.
"""

from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi import HTTPException
from fastapi.responses import JSONResponse
from starlette.requests import Request

import oss.src.apis.fastapi.service_accounts.router as service_accounts_router
import oss.src.core.accounts.service as accounts_service
import oss.src.core.service_accounts.service as service_accounts_service
from oss.src.apis.fastapi.accounts.router import PlatformAdminAccountsRouter
from oss.src.apis.fastapi.shared import api_key_audit
from oss.src.core.access import api_keys as api_keys_module
from oss.src.core.access.api_keys import hashed_key_of_token
from oss.src.core.access.dtos import (
    PrincipalKind,
    PrincipalRef,
    RequestCredentialKind,
)
from oss.src.dbs.postgres.service_accounts.dao import ServiceAccountsDAO
from oss.src.middlewares import auth
from oss.src.routers import api_key_router
from oss.src.services import api_key_service, db_manager
from oss.src.utils.env import env
from oss.tests.pytest.utils.cache import FakeCache

PREFIX = "AbCd1234"
TOKEN = f"{PREFIX}.{'f' * 64}"
HASHED_KEY = hashed_key_of_token(TOKEN)


class _Scalars(list):
    def first(self):
        return self[0] if self else None

    def all(self):
        return list(self)


class _Session:
    """A transaction over the key table: a delete takes effect only on commit."""

    def __init__(self, world, *, result, deletes_on_execute):
        self.world = world
        # One result for every statement, or a list: one per statement, in order.
        self.results = list(result) if isinstance(result, list) else None
        self.result = result
        self.deletes_on_execute = deletes_on_execute
        self.pending = set()
        self.committed = False
        self.rolled_back = False

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False

    async def execute(self, *args, **kwargs):
        if self.deletes_on_execute:
            self.pending.add(HASHED_KEY)
        return self.results.pop(0) if self.results is not None else self.result

    async def delete(self, row):
        self.pending.add(row.hashed_key)

    async def flush(self):
        pass

    async def commit(self):
        for hashed_key in self.pending:
            self.world.keys.pop(hashed_key, None)
        self.pending.clear()
        self.committed = True

    async def rollback(self):
        self.pending.clear()
        self.rolled_back = True


@pytest.fixture
def world(monkeypatch):
    """One valid key in the table, a cache over a dict, and the middleware that reads
    both. The refusal limit is off: a refused key answers 401."""

    cache = FakeCache().install(monkeypatch, auth, api_keys_module)
    monkeypatch.setattr(env.agenta.api_key_refusal_limit, "enabled", False)
    key_id = uuid4()
    state = SimpleNamespace(
        cache=cache,
        key_id=key_id,
        keys={HASHED_KEY: SimpleNamespace(id=key_id, hashed_key=HASHED_KEY)},
        reads=0,
        session=None,
    )
    project_id = uuid4()

    async def _use_api_key(*, key):
        state.reads += 1
        if hashed_key_of_token(key) not in state.keys:
            return False
        return SimpleNamespace(
            id=key_id,
            project_id=project_id,
            created_by_id=uuid4(),
            service_account_id=None,
            is_personal=True,
            expiration_date=None,
            user=SimpleNamespace(email="member@test.agenta.ai"),
        )

    async def _get_project_by_id(project_id):
        return SimpleNamespace(
            id=project_id,
            organization_id=uuid4(),
            organization=SimpleNamespace(name="Organization"),
        )

    async def _invalidate(*, keys, source):
        return True

    class _Log:
        def __getattr__(self, level):
            def write(message, *args, **fields):
                state.audit.append((message, fields))

            return write

    state.audit = []
    monkeypatch.setattr(api_key_audit, "log", _Log())
    monkeypatch.setattr(auth.api_key_service, "use_api_key", _use_api_key)
    monkeypatch.setattr(auth.db_manager, "get_project_by_id", _get_project_by_id)
    for module in (api_key_service, service_accounts_service, accounts_service):
        monkeypatch.setattr(module, "invalidate_deleted_api_keys", _invalidate)
    return state


def _route_request():
    request = Request(
        {
            "type": "http",
            "method": "DELETE",
            "path": "/keys",
            "headers": [],
            "query_string": b"",
            "scheme": "http",
            "server": ("testserver", 80),
            "root_path": "",
            "client": ("192.0.2.7", 4444),
        }
    )
    user_id = uuid4()
    request.state.principal = PrincipalRef(kind=PrincipalKind.HUMAN, id=user_id)
    request.state.credential_kind = RequestCredentialKind.BEARER_SESSION
    request.state.user_id = str(user_id)
    request.state.project_id = str(uuid4())
    return request


async def _allowed(**kwargs):
    return True


def _engine(session):
    return SimpleNamespace(session=lambda: session)


async def _delete_personal(world, monkeypatch):
    world.session = _Session(
        world,
        result=SimpleNamespace(scalars=lambda: _Scalars([world.keys[HASHED_KEY]])),
        deletes_on_execute=False,
    )
    monkeypatch.setattr(
        api_key_service, "get_transactions_engine", lambda: _engine(world.session)
    )
    monkeypatch.setattr(api_key_router, "check_action_access", _allowed)
    response = await api_key_router.delete_api_key(_route_request(), key_prefix=PREFIX)
    return response.status_code if isinstance(response, JSONResponse) else 200


async def _delete_service_account_key(world, monkeypatch):
    world.session = _Session(
        world,
        result=SimpleNamespace(first=lambda: SimpleNamespace(hashed_key=HASHED_KEY)),
        deletes_on_execute=True,
    )
    router = _service_accounts_router(world, monkeypatch)
    await router.delete_service_account_key(
        request=_route_request(), service_account_id=uuid4(), key_id=world.key_id
    )
    return 200


def _service_accounts_router(world, monkeypatch):
    async def _no_bindings(self, **kwargs):
        pass

    monkeypatch.setattr(service_accounts_router, "check_action_access", _allowed)
    monkeypatch.setattr(
        service_accounts_service.ServiceAccountsService, "_invalidate", _no_bindings
    )
    return service_accounts_router.ServiceAccountsRouter(
        service_accounts_service=service_accounts_service.ServiceAccountsService(
            service_accounts_dao=ServiceAccountsDAO(engine=_engine(world.session)),
            access_service=None,
        )
    )


async def _delete_service_account(world, monkeypatch):
    account = SimpleNamespace(id=uuid4(), deleted_at=None)
    world.session = _Session(
        world,
        result=[
            SimpleNamespace(scalar_one_or_none=lambda: account),
            SimpleNamespace(
                all=lambda: [SimpleNamespace(id=world.key_id, hashed_key=HASHED_KEY)]
            ),
        ],
        deletes_on_execute=True,
    )
    router = _service_accounts_router(world, monkeypatch)
    await router.delete_service_account(
        request=_route_request(), service_account_id=uuid4()
    )
    return 200


async def _delete_as_admin(world, monkeypatch):
    world.session = _Session(
        world,
        result=SimpleNamespace(scalars=lambda: _Scalars([HASHED_KEY])),
        deletes_on_execute=True,
    )
    monkeypatch.setattr(
        db_manager, "get_transactions_engine", lambda: _engine(world.session)
    )

    async def _get_key(key_id):
        return world.keys.get(HASHED_KEY)

    monkeypatch.setattr(accounts_service, "_db_get_api_key_by_id", _get_key)
    router = PlatformAdminAccountsRouter(
        accounts_service=accounts_service.PlatformAdminAccountsService.__new__(
            accounts_service.PlatformAdminAccountsService
        )
    )
    await router.delete_api_key(_route_request(), api_key_id=str(world.key_id))
    return 200


_DELETES = [
    _delete_personal,
    _delete_service_account_key,
    _delete_service_account,
    _delete_as_admin,
]


async def _status(delete, world, monkeypatch):
    try:
        return await delete(world, monkeypatch)
    except HTTPException as exc:
        return exc.status_code


async def _request_with_key():
    request = _route_request()
    try:
        await auth.verify_apikey_token(request=request, apikey_token=TOKEN)
    except HTTPException as exc:
        return exc.status_code
    return 200


@pytest.mark.parametrize("delete", _DELETES)
async def test_a_deleted_key_fails_on_the_next_request(delete, world, monkeypatch):
    assert await _request_with_key() == 200
    assert await _request_with_key() == 200
    assert world.reads == 1  # the valid state is cached

    assert await _status(delete, world, monkeypatch) == 200

    assert world.session.committed
    assert HASHED_KEY not in world.keys
    assert await _request_with_key() == 401
    assert world.reads == 1  # refused from the cache, without a database read


@pytest.mark.parametrize("delete", _DELETES)
async def test_a_failed_refusal_write_keeps_the_key_and_answers_503(
    delete, world, monkeypatch
):
    monkeypatch.setattr(env.agenta.api.caching, "enabled", True)
    assert await _request_with_key() == 200

    world.cache.fail = True
    assert await _status(delete, world, monkeypatch) == 503

    assert world.session.rolled_back and not world.session.committed
    assert HASHED_KEY in world.keys
    ((message, fields),) = world.audit
    assert message == "[access] api key delete refused"
    assert fields["refusal"] == "cache_unavailable"
    assert fields["user_id"] and fields["target_id"]
    world.cache.fail = False
    assert await _request_with_key() == 200


@pytest.mark.parametrize("other_delete", [False, True])
@pytest.mark.parametrize("delete", _DELETES)
async def test_a_rollback_removes_only_the_refusal_of_this_delete(
    delete, other_delete, world, monkeypatch
):
    """Redis stores the refusal, then the call reports a failure: the delete rolls back,
    answers 503 and removes its refusal. The refusal of another delete stays, and as it
    is provisional the key works while the database has it."""

    monkeypatch.setattr(env.agenta.api.caching, "enabled", True)
    assert await _request_with_key() == 200

    async def _stored_then_failed(**kwargs):
        if other_delete:
            kwargs["value"] = {"deny": True, "attempt": "other"}
        await world.cache.set_cache(**kwargs)
        return None

    monkeypatch.setattr(api_keys_module, "set_cache", _stored_then_failed)
    assert await _status(delete, world, monkeypatch) == 503

    assert HASHED_KEY in world.keys
    assert len(world.cache.store) == (1 if other_delete else 0)
    assert await _request_with_key() == 200


@pytest.mark.parametrize("reached_the_database", [False, True])
@pytest.mark.parametrize("delete", _DELETES)
async def test_after_a_failed_commit_the_database_decides(
    delete, reached_the_database, world, monkeypatch
):
    """The commit reports a failure, but it may have reached the database. No valid state
    is cached, so each request reads what the database has."""

    monkeypatch.setattr(env.agenta.api.caching, "enabled", True)
    assert await _request_with_key() == 200

    async def _failed_commit(self):
        if reached_the_database:
            world.keys.clear()
        raise RuntimeError("commit failed")

    monkeypatch.setattr(_Session, "commit", _failed_commit)
    try:
        status = await _status(delete, world, monkeypatch)
    except RuntimeError:
        status = 500

    assert status == 500
    assert world.session.rolled_back
    if not reached_the_database:
        assert await _request_with_key() == 200
        world.keys.clear()
    assert await _request_with_key() == 401


@pytest.mark.parametrize("delete", _DELETES)
async def test_a_delete_that_the_database_refuses_leaves_the_key_valid(
    delete, world, monkeypatch
):
    async def _failed_flush(self):
        raise RuntimeError("flush failed")

    monkeypatch.setattr(_Session, "flush", _failed_flush)
    try:
        status = await _status(delete, world, monkeypatch)
    except RuntimeError:
        status = 500

    assert status == 500
    assert not world.session.committed
    assert await _request_with_key() == 200


# -- scope deletes: a project or an organization goes with its keys --------------------


class _ScopeSession:
    """The statements of a scope delete over the key table: the lock reads, the key
    delete (RETURNING the stored hashes) and the scope delete, which cascades to the
    keys as in the database. Deletes take effect only on commit."""

    def __init__(self, world):
        self.world = world
        self.pending = set()
        self.committed = False
        self.rolled_back = False
        self.scope_deleted = False
        self.membership_deletes = set()
        self.project = SimpleNamespace(
            id=world.project_id, organization_id=uuid4(), is_default=False
        )

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False

    async def execute(self, statement, *args, **kwargs):
        table = getattr(statement, "table", None)
        if getattr(statement, "is_delete", False) and table.name == "api_keys":
            self.pending.update(self.world.keys)
            return SimpleNamespace(scalars=lambda: _Scalars(list(self.world.keys)))
        if getattr(statement, "is_delete", False):
            if table.name in {"organization_members", "project_members"}:
                self.membership_deletes.add(table.name)
            await self.delete(None)
            return SimpleNamespace()
        selected = statement.column_descriptions[0]
        if selected["name"] == "id" and selected["entity"].__tablename__ == "projects":
            ids = [self.world.project_id]
            return SimpleNamespace(scalars=lambda: SimpleNamespace(all=lambda: ids))
        # The organization lock and the organization read of the user route.
        return SimpleNamespace(scalars=lambda: _Scalars([self.project]))

    async def get(self, model, key):
        return self.project

    async def delete(self, row):
        # The database cascades the scope delete to its keys.
        self.scope_deleted = True
        self.pending.update(self.world.keys)

    async def flush(self):
        pass

    async def commit(self):
        for hashed_key in self.pending:
            self.world.keys.pop(hashed_key, None)
        self.pending.clear()
        self.committed = True

    async def rollback(self):
        self.pending.clear()
        self.scope_deleted = False
        self.rolled_back = True


_SCOPE_DELETES = {
    "project": lambda w: db_manager.delete_project(str(w.project_id)),
    "organization": lambda w: db_manager.delete_organization(str(uuid4())),
    "admin_project": lambda w: db_manager.admin_delete_project(w.project_id),
    "admin_organization": lambda w: db_manager.admin_delete_organization(uuid4()),
}


@pytest.fixture
def scope_world(world, monkeypatch):
    world.project_id = uuid4()
    world.session = _ScopeSession(world)
    monkeypatch.setattr(
        db_manager, "get_transactions_engine", lambda: _engine(world.session)
    )

    return world


@pytest.mark.parametrize("delete", _SCOPE_DELETES)
async def test_a_key_of_a_deleted_scope_fails_on_the_next_request(
    delete, scope_world, monkeypatch
):
    assert await _request_with_key() == 200
    assert scope_world.reads == 1  # the valid state is cached

    await _SCOPE_DELETES[delete](scope_world)

    assert scope_world.session.committed
    assert HASHED_KEY not in scope_world.keys
    assert await _request_with_key() == 401
    assert scope_world.reads == 1  # refused from the cache, without a database read


@pytest.mark.parametrize("delete", _SCOPE_DELETES)
async def test_a_failed_refusal_write_keeps_the_scope_and_its_keys(
    delete, scope_world, monkeypatch
):
    from oss.src.core.access.api_keys import ApiKeyStatesUnavailable

    monkeypatch.setattr(env.agenta.api.caching, "enabled", True)
    assert await _request_with_key() == 200

    scope_world.cache.fail = True
    with pytest.raises(ApiKeyStatesUnavailable):
        await _SCOPE_DELETES[delete](scope_world)

    session = scope_world.session
    assert session.rolled_back and not session.committed
    assert not session.scope_deleted and HASHED_KEY in scope_world.keys
    scope_world.cache.fail = False
    assert await _request_with_key() == 200


async def _delete_account_batch():
    await db_manager.admin_delete_accounts_batch(
        org_ids=[uuid4()], project_ids=[], user_ids=[]
    )


async def test_a_key_of_a_deleted_account_fails_on_the_next_request(scope_world):
    assert await _request_with_key() == 200
    assert scope_world.reads == 1  # the valid state is cached

    await _delete_account_batch()

    assert await _request_with_key() == 401
    assert scope_world.reads == 1  # refused from the cache, without a database read


async def test_a_failed_refusal_write_does_not_stop_an_account_delete(
    scope_world, monkeypatch
):
    monkeypatch.setattr(env.agenta.api.caching, "enabled", True)
    scope_world.cache.fail = True

    await _delete_account_batch()

    assert scope_world.session.committed
    assert HASHED_KEY not in scope_world.keys


async def test_the_project_route_answers_503_and_logs_the_refusal(
    scope_world, monkeypatch
):
    from oss.src.core.access.api_keys import ApiKeyStatesUnavailable
    from oss.src.routers import projects_router

    request = _route_request()
    request.state.organization_id = str(scope_world.session.project.organization_id)

    async def _project(**kwargs):
        return scope_world.session.project

    async def _listing(request, project_id):
        return object()

    async def _nothing(*args, **kwargs):
        return None

    async def _person():
        return True

    async def _unavailable(project_id):
        raise ApiKeyStatesUnavailable()

    monkeypatch.setattr(projects_router.db_manager, "fetch_project_by_id", _project)
    monkeypatch.setattr(projects_router, "_fetch_listing", _listing)
    monkeypatch.setattr(projects_router, "_require", _nothing)
    monkeypatch.setattr(projects_router, "check_organization_write", _person)
    monkeypatch.setattr(
        projects_router, "read_scope_principals_before_delete", _nothing
    )
    monkeypatch.setattr(projects_router.db_manager, "delete_project", _unavailable)

    response = await projects_router.delete_project(
        project_id=scope_world.project_id, request=request
    )

    assert response.status_code == 503
    ((message, fields),) = scope_world.audit
    assert message == "[access] api key delete refused"
    assert fields["target_kind"] == "project"
    assert fields["refusal"] == "cache_unavailable"


def _unavailable(*args, **kwargs):
    from oss.src.core.access.api_keys import ApiKeyStatesUnavailable

    async def fail(*args, **kwargs):
        raise ApiKeyStatesUnavailable()

    return fail


async def _organization_route(world, monkeypatch):
    from oss.src.routers import organization_router

    async def _yes(*args, **kwargs):
        return True

    async def _two(*args, **kwargs):
        return 2

    monkeypatch.setattr(organization_router, "_check_org_owner", _yes)
    monkeypatch.setattr(
        organization_router.db_manager, "count_organizations_by_owner", _two
    )
    monkeypatch.setattr(
        organization_router.db_manager, "delete_organization", _unavailable()
    )
    response = await organization_router.delete_organization(
        _route_request(), organization_id=str(uuid4())
    )
    return response.status_code, "organization"


async def _admin_route(world, monkeypatch):
    router = PlatformAdminAccountsRouter(
        accounts_service=accounts_service.PlatformAdminAccountsService.__new__(
            accounts_service.PlatformAdminAccountsService
        )
    )
    monkeypatch.setattr(router.accounts_service, "delete_project", _unavailable())
    try:
        await router.delete_project(_route_request(), project_id=str(uuid4()))
    except HTTPException as exc:
        return exc.status_code, "project"
    return 200, "project"


@pytest.mark.parametrize(
    "route",
    [
        _organization_route,
        _admin_route,
    ],
)
async def test_a_scope_route_answers_503_and_logs_the_refusal(
    route, world, monkeypatch
):
    status, target_kind = await route(world, monkeypatch)

    assert status == 503
    ((message, fields),) = world.audit
    assert message == "[access] api key delete refused"
    assert fields["target_kind"] == target_kind
    assert fields["refusal"] == "cache_unavailable"


async def test_the_scope_rows_are_locked_before_the_keys_go():
    """The organizations and projects are locked FOR UPDATE before the key delete, so
    no key or project is added to them until the commit."""

    from oss.src.dbs.postgres.access.api_keys import delete_api_keys_of_scopes

    statements = []

    class _Recording:
        async def execute(self, statement, *args, **kwargs):
            statements.append(statement)
            ids = [uuid4()]
            return SimpleNamespace(
                scalars=lambda: (
                    _Scalars(ids)
                    if not getattr(statement, "is_delete", False)
                    else _Scalars(["aaaa.hash"])
                ),
            )

    organization_id, project_id = uuid4(), uuid4()
    hashed_keys = await delete_api_keys_of_scopes(
        _Recording(), organization_ids=[organization_id], project_ids=[project_id]
    )

    assert hashed_keys == ["aaaa.hash"]
    organizations, projects, keys = statements
    # Each statement is scoped to the given organizations and projects only.
    assert list(organizations.compile().params.values()) == [[organization_id]]
    assert sorted(map(str, projects.compile().params.values())) == sorted(
        [str([organization_id]), str([project_id])]
    )
    assert len(keys.compile().params) == 1
    assert organizations._for_update_arg is not None
    assert organizations.column_descriptions[0]["entity"].__tablename__ == (
        "organizations"
    )
    assert projects._for_update_arg is not None
    assert projects.column_descriptions[0]["entity"].__tablename__ == "projects"
    assert keys.is_delete and keys.table.name == "api_keys"


@pytest.mark.parametrize("delete", _DELETES)
async def test_a_delete_slower_than_the_refusal_budget_rolls_back(
    delete, world, monkeypatch
):
    """A refusal lives for the cache TTL from its write: a delete that would commit too
    late, when a refusal could be about to expire, rolls back and answers 503."""

    monkeypatch.setattr(api_keys_module, "_REFUSAL_COMMIT_BUDGET_SECONDS", -1)
    assert await _request_with_key() == 200

    assert await _status(delete, world, monkeypatch) == 503

    assert world.session.rolled_back and not world.session.committed
    assert HASHED_KEY in world.keys


async def test_the_refusals_are_written_again_after_the_commit(monkeypatch):
    """Each refusal then lives a full TTL from the commit, for a request that read its
    key before the commit; a failed rewrite is logged and the delete stands."""

    from oss.src.core.access.api_keys import commit_key_delete

    events = []

    class _Session:
        async def flush(self):
            events.append("flush")

        async def commit(self):
            events.append("commit")

        async def rollback(self):
            events.append("rollback")

    async def _deny(*, hashed_keys, attempt=None):
        events.append(("deny", list(hashed_keys)))
        return events.count("commit") == 0  # the rewrite after the commit fails

    warnings = []
    monkeypatch.setattr(api_keys_module, "deny_api_key_states", _deny)
    monkeypatch.setattr(
        api_keys_module,
        "log",
        SimpleNamespace(warning=lambda message, **fields: warnings.append(message)),
    )

    await commit_key_delete(_Session(), hashed_keys=["aaaa.hash", None, "bbbb.hash"])

    assert events == [
        "flush",
        ("deny", ["aaaa.hash", "bbbb.hash"]),
        "commit",
        ("deny", ["aaaa.hash", "bbbb.hash"]),
    ]
    assert warnings == ["[access] api key state refusal rewrite failed after a delete"]


def test_the_refusal_budget_leaves_half_of_the_refusal_lifetime():
    from oss.src.utils.caching import AGENTA_CACHE_TTL

    assert 0 < api_keys_module._REFUSAL_COMMIT_BUDGET_SECONDS <= AGENTA_CACHE_TTL / 2
