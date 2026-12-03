"""`ServiceAccountsService`: offered roles only, and cache clearing after each write."""

from types import SimpleNamespace
from uuid import uuid4

import pytest

import oss.src.core.service_accounts.service as service_module
from oss.src.core.access.dtos import PrincipalKind, PrincipalRef
from oss.src.core.access.types import RoleNotOffered
from oss.src.core.service_accounts.dtos import (
    DeletedServiceAccount,
    ServiceAccount,
    ServiceAccountCreate,
    ServiceAccountEdit,
    ServiceAccountKey,
)
from oss.src.core.service_accounts.service import ServiceAccountsService
from oss.src.core.service_accounts.types import (
    ServiceAccountKeyNotFound,
    ServiceAccountNotFound,
)


class _Access:
    def __init__(self, offered=("admin", "member")):
        self.offered = offered
        self.invalidated = []

    async def require_offered_role(self, *, organization_id, role):
        if role not in self.offered:
            raise RoleNotOffered()

    async def invalidate_principals(self, *, principals):
        self.invalidated.extend(principals)


class _DAO:
    def __init__(self):
        self.accounts = {}
        self.keys = {}
        self.bindings = {}

    async def create(self, *, project_id, user_id, service_account_create):
        account = ServiceAccount(
            id=uuid4(),
            name=service_account_create.name,
            role=service_account_create.role,
        )
        self.accounts[account.id] = account
        return account

    async def fetch(self, *, project_id, service_account_id):
        return self.accounts.get(service_account_id)

    async def edit(
        self, *, project_id, user_id, service_account_id, service_account_edit
    ):
        account = self.accounts[service_account_id].model_copy(
            update=service_account_edit.model_dump()
        )
        self.accounts[service_account_id] = account
        return account

    async def delete(self, *, project_id, user_id, service_account_id):
        if self.accounts.pop(service_account_id, None) is None:
            return None
        keys = self.keys.pop(service_account_id, [])
        return DeletedServiceAccount(
            id=service_account_id,
            api_key_ids=[key.id for key in keys],
            hashed_keys=[f"{key.prefix}.hash" for key in keys],
        )

    async def list_binding_ids(self, *, project_id, service_account_id):
        return self.bindings.get(service_account_id, [])

    async def list_keys(self, *, project_id, service_account_id):
        return self.keys.get(service_account_id, [])

    async def delete_key(self, *, project_id, service_account_id, key_id):
        keys = self.keys.get(service_account_id, [])
        for key in keys:
            if key.id == key_id:
                keys.remove(key)
                return f"{key.prefix}.hash"
        return None


@pytest.fixture
def world(monkeypatch):
    access, dao = _Access(), _DAO()
    states = []

    async def _deleted_keys(*, keys, source):
        keys = list(keys)
        states.extend(hashed for _, hashed in keys)
        access.invalidated.extend(
            PrincipalRef(kind=PrincipalKind.API_KEY, id=key_id) for key_id, _ in keys
        )

    monkeypatch.setattr(service_module, "invalidate_deleted_api_keys", _deleted_keys)
    return SimpleNamespace(
        access=access,
        dao=dao,
        states=states,
        service=ServiceAccountsService(service_accounts_dao=dao, access_service=access),
        scope={"project_id": uuid4()},
    )


def _key():
    return ServiceAccountKey(id=uuid4(), prefix=uuid4().hex[:8])


async def test_owner_and_unoffered_roles_are_refused(world):
    for role in ("owner", "editor"):
        with pytest.raises(RoleNotOffered):
            await world.service.create(
                organization_id=uuid4(),
                user_id=uuid4(),
                service_account_create=ServiceAccountCreate(name="ci", role=role),
                **world.scope,
            )
    assert world.dao.accounts == {}


async def test_role_change_clears_the_account_and_its_key_references(world):
    account = await world.service.create(
        organization_id=uuid4(),
        user_id=uuid4(),
        service_account_create=ServiceAccountCreate(name="ci", role="admin"),
        **world.scope,
    )
    key = _key()
    world.dao.keys[account.id] = [key]

    await world.service.edit(
        organization_id=uuid4(),
        user_id=uuid4(),
        service_account_id=account.id,
        service_account_edit=ServiceAccountEdit(name="ci", role="member"),
        **world.scope,
    )

    assert world.access.invalidated == [
        PrincipalRef(kind=PrincipalKind.SERVICE_ACCOUNT, id=account.id),
        PrincipalRef(kind=PrincipalKind.API_KEY, id=key.id),
    ]


async def test_every_edit_clears_the_cache(world):
    """A stale form can send the old role with a new name: the write still sets the
    role, so the cache is cleared on every edit, not only on a role change."""

    account = await world.service.create(
        organization_id=uuid4(),
        user_id=uuid4(),
        service_account_create=ServiceAccountCreate(name="ci", role="admin"),
        **world.scope,
    )
    # Another admin changed the role meanwhile; this form still says `admin`.
    world.dao.accounts[account.id] = account.model_copy(update={"role": "member"})

    await world.service.edit(
        organization_id=uuid4(),
        user_id=uuid4(),
        service_account_id=account.id,
        service_account_edit=ServiceAccountEdit(name="deploys", role="admin"),
        **world.scope,
    )

    assert world.access.invalidated == [
        PrincipalRef(kind=PrincipalKind.SERVICE_ACCOUNT, id=account.id)
    ]


async def test_delete_clears_the_account_its_keys_and_their_states(world):
    account = await world.service.create(
        organization_id=uuid4(),
        user_id=uuid4(),
        service_account_create=ServiceAccountCreate(name="ci", role="admin"),
        **world.scope,
    )
    keys = [_key(), _key()]
    world.dao.keys[account.id] = list(keys)

    await world.service.delete(
        user_id=uuid4(), service_account_id=account.id, **world.scope
    )

    assert world.states == [f"{key.prefix}.hash" for key in keys]
    assert set(world.access.invalidated) == {
        PrincipalRef(kind=PrincipalKind.SERVICE_ACCOUNT, id=account.id),
        *(PrincipalRef(kind=PrincipalKind.API_KEY, id=key.id) for key in keys),
    }
    with pytest.raises(ServiceAccountNotFound):
        await world.service.delete(
            user_id=uuid4(), service_account_id=account.id, **world.scope
        )


async def test_key_delete_clears_its_state(world):
    account_id = uuid4()
    key = _key()
    world.dao.keys[account_id] = [key]

    await world.service.delete_key(
        service_account_id=account_id, key_id=key.id, **world.scope
    )

    assert world.states == [f"{key.prefix}.hash"]
    with pytest.raises(ServiceAccountKeyNotFound):
        await world.service.delete_key(
            service_account_id=account_id, key_id=key.id, **world.scope
        )


async def test_edit_and_delete_clear_the_bindings_the_account_created(world):
    """A binding a service account created carries the account's role in its cached
    record: a role change and a delete clear it."""
    account = await world.service.create(
        organization_id=uuid4(),
        user_id=uuid4(),
        service_account_create=ServiceAccountCreate(name="ci", role="admin"),
        **world.scope,
    )
    binding = uuid4()
    world.dao.bindings[account.id] = [binding]
    binding_ref = PrincipalRef(kind=PrincipalKind.INSTALLATION, id=binding)

    await world.service.edit(
        organization_id=uuid4(),
        user_id=uuid4(),
        service_account_id=account.id,
        service_account_edit=ServiceAccountEdit(name="ci", role="member"),
        **world.scope,
    )
    assert binding_ref in world.access.invalidated

    world.access.invalidated.clear()
    await world.service.delete(
        user_id=uuid4(), service_account_id=account.id, **world.scope
    )
    assert binding_ref in world.access.invalidated
