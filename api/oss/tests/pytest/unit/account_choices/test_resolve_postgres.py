"""`AccountChoicesService.resolve` on a real Postgres: the resolution chain of every item
kind, and exactly ONE SQL read for a run's "user" items. Skipped when Postgres is not
reachable."""

from contextlib import contextmanager
import json
import socket
from types import SimpleNamespace
import time
import traceback
import uuid
from urllib.parse import urlparse

import pytest
import pytest_asyncio
from sqlalchemy import event, text

from agenta.sdk.agents.accounts import UserItem, user_item_key

import oss.src.dbs.postgres.secrets.dao as secrets_dao_module
import oss.src.dbs.postgres.shared.engine as engine_module
import oss.src.models.db_models  # noqa: F401
from oss.src.core.account_choices.claims import run_accounts_claim
from oss.src.core.account_choices.dtos import (
    AccountChoiceUpsert,
    AccountMatch,
    ItemAccount,
    StoredItemAccount,
)
from oss.src.core.account_choices.exceptions import (
    AccountDataUnreadable,
    AccountNotForItem,
    AccountNotYours,
    AccountStorageError,
    ChoiceNotSupported,
)
from oss.src.core.account_choices.service import AccountChoicesService
from oss.src.core.gateway.connections.dtos import (
    ConnectionCreate,
    ConnectionProviderKind,
)
from oss.src.core.gateways.mcps.oauth.storage import grant_slug, token_slug
from oss.src.core.secrets.dtos import CreateSecretDTO, SecretOwner
from oss.src.core.secrets.enums import SecretKind
from oss.src.core.secrets.sealing import KEY_BYTES, DataKey, close_value
from oss.src.core.secrets.services import VaultService
from oss.src.core.secrets.types import MasterKeyNotAccepted
from oss.src.dbs.postgres.account_choices.dao import AccountChoicesDAO
from oss.src.dbs.postgres.gateway.connections.dao import ConnectionsDAO
from oss.src.dbs.postgres.secrets.dao import SecretsDAO
from oss.src.dbs.postgres.shared.engine import get_transactions_engine
from oss.src.utils.env import env
from oss.tests.pytest.utils.data_keys import add_local_data_key, as_former_release

pytestmark = [pytest.mark.asyncio, pytest.mark.integration]


def _reachable() -> bool:
    parsed = urlparse(env.postgres.uri_core)
    try:
        with socket.create_connection(
            (parsed.hostname or "postgres", parsed.port or 5432), timeout=0.5
        ):
            return True
    except OSError:
        return False


@pytest.fixture(autouse=True)
def _skip_without_postgres():
    if not _reachable():
        pytest.skip("Postgres not reachable")


@pytest_asyncio.fixture(autouse=True)
async def _fresh_engine_per_test():
    engine_module._transactions_engine = None
    yield
    if engine_module._transactions_engine is not None:
        await engine_module._transactions_engine.close()
        engine_module._transactions_engine = None


def item(kind: str, match_text: str) -> UserItem:
    return UserItem(
        item_key=user_item_key(kind=kind, match_text=match_text),
        kind=kind,
        match_text=match_text,
        paths=[],
    )


_init = SecretsDAO.__init__


def _former_release_init(self, *args, **kwargs):
    _init(self, *args, **kwargs)
    as_former_release(self)


@pytest_asyncio.fixture(params=["old format", "new format"])
async def world(request, monkeypatch):
    engine = get_transactions_engine()
    alice, bob = uuid.uuid4(), uuid.uuid4()
    organization_id, workspace_id, project_id = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    artifact_id, other_organization_id = uuid.uuid4(), uuid.uuid4()
    oauth_server, token_server = uuid.uuid4(), uuid.uuid4()
    async with engine.session() as session:
        for user in (alice, bob):
            await session.execute(
                text(
                    "INSERT INTO users (id, uid, username, email) "
                    "VALUES (:id, :uid, 'accounts-test', :email)"
                ),
                {"id": user, "uid": str(user), "email": f"{user.hex[:10]}@example.com"},
            )
        for organization in (organization_id, other_organization_id):
            await session.execute(
                text(
                    "INSERT INTO organizations (id, name, owner_id) "
                    "VALUES (:id, 'o', :u)"
                ),
                {"id": organization, "u": alice},
            )
        await session.execute(
            text(
                "INSERT INTO workspaces (id, name, organization_id) VALUES (:id, 'w', :o)"
            ),
            {"id": workspace_id, "o": organization_id},
        )
        await session.execute(
            text(
                "INSERT INTO projects (id, project_name, workspace_id, organization_id) "
                "VALUES (:id, 'p', :w, :o)"
            ),
            {"id": project_id, "w": workspace_id, "o": organization_id},
        )
        await session.execute(
            text(
                "INSERT INTO workflow_artifacts (project_id, id, slug) "
                "VALUES (:p, :id, :slug)"
            ),
            {
                "p": project_id,
                "id": artifact_id,
                "slug": f"agent-{artifact_id.hex[:8]}",
            },
        )
        for endpoint_id, slug, mode in (
            (oauth_server, "linear", "OAUTH"),
            (token_server, "notion", "API_KEY"),
            (uuid.uuid4(), "open-docs", "NONE"),
        ):
            await session.execute(
                text(
                    "INSERT INTO mcps_endpoints (id, project_id, slug, auth_mode) "
                    "VALUES (:id, :p, :slug, :mode)"
                ),
                {"id": endpoint_id, "p": project_id, "slug": slug, "mode": mode},
            )
        await session.commit()

    data_keys = {}
    if request.param == "old format":
        monkeypatch.setattr(SecretsDAO, "__init__", _former_release_init)
    else:
        for organization in (organization_id, other_organization_id):
            data_keys[organization] = await add_local_data_key(
                engine, organization_id=organization, crypt_key=env.agenta.crypt_key
            )

    yield dict(
        # Empty: the organizations store their secrets in the old format.
        data_keys=data_keys,
        alice=alice,
        bob=bob,
        organization_id=organization_id,
        other_organization_id=other_organization_id,
        project_id=project_id,
        artifact_id=artifact_id,
        oauth_server=oauth_server,
        token_server=token_server,
    )

    async with engine.session() as session:
        await session.execute(
            text("DELETE FROM organizations WHERE id = ANY(:ids)"),
            {"ids": [organization_id, other_organization_id]},
        )
        await session.execute(
            text("DELETE FROM users WHERE id = ANY(:ids)"), {"ids": [alice, bob]}
        )
        await session.commit()


@contextmanager
def _count_statements():
    statements = []
    sync_engine = get_transactions_engine()._engine.sync_engine

    def count(_conn, _cursor, statement, *_args, **_kwargs):
        # The pool's liveness ping is not a statement of the code under test.
        if statement.strip().upper() != "SELECT 1":
            statements.append(statement)

    event.listen(sync_engine, "before_cursor_execute", count)
    try:
        yield statements
    finally:
        event.remove(sync_engine, "before_cursor_execute", count)


def _service() -> AccountChoicesService:
    return AccountChoicesService(account_choices_dao=AccountChoicesDAO())


async def _connection(owner, slug, *, valid=True):
    return await ConnectionsDAO().create_connection(
        project_id=None,
        user_id=owner.id,
        owner=owner,
        connection_create=ConnectionCreate(
            slug=slug,
            provider_key=ConnectionProviderKind.COMPOSIO,
            integration_key="gmail",
            flags={"is_active": True, "is_valid": valid},
        ),
    )


def _secret(slug, kind, data):
    return CreateSecretDTO.model_validate(
        {"slug": slug, "header": {"name": slug}, "secret": {"kind": kind, "data": data}}
    )


async def test_the_chain_of_every_kind_in_one_read(world):
    alice = SecretOwner.for_user(
        organization_id=world["organization_id"], user_id=world["alice"]
    )
    vault = VaultService(SecretsDAO())
    default = await _connection(alice, "gmail-main")
    other = await _connection(alice, "gmail-other", valid=False)
    custom = await vault.create_personal_secret(
        organization_id=world["organization_id"],
        user_id=world["alice"],
        create_secret_dto=_secret(
            "github", "custom_secret", {"secret": {"format": "text", "content": "v"}}
        ),
    )
    expired_grant = await vault.put_personal_secret(
        organization_id=world["organization_id"],
        user_id=world["alice"],
        create_secret_dto=_secret(
            grant_slug(world["oauth_server"]),
            "oauth_grant",
            {
                "grant": {
                    "server": "https://mcp.example.com",
                    "scopes": [],
                    "access_token": "a",
                    "expires_at": int(time.time()) - 60,
                    "account_name": "alice@example.com",
                }
            },
        ),
    )
    await vault.put_personal_secret(
        organization_id=world["organization_id"],
        user_id=world["alice"],
        create_secret_dto=_secret(
            token_slug(world["token_server"]),
            "mcp_token",
            {"secret": {"format": "text", "content": "t"}},
        ),
    )
    service = _service()
    await service.upsert(
        organization_id=world["organization_id"],
        project_id=world["project_id"],
        user_id=world["alice"],
        choice=AccountChoiceUpsert(
            workflow_id=world["artifact_id"],
            item_key="secret:user/GITHUB_TOKEN",
            secret_id=custom.id,
        ),
    )

    items = [
        item("app_connection", "gmail"),
        item("secret", "GITHUB_TOKEN"),
        item("secret", "OTHER_TOKEN"),
        item("mcp_server", "linear"),
        item("mcp_server", "notion"),
        item("mcp_server", "open-docs"),
        item("subscription", "claude"),
    ]
    with _count_statements() as statements:
        resolved = await service.resolve(
            organization_id=world["organization_id"],
            project_id=world["project_id"],
            artifact_id=world["artifact_id"],
            user_id=world["alice"],
            items=items,
        )
    # One read. Postgres decrypts the bytes it returned only in the old format.
    read, *decrypt = statements
    assert "pgp_sym_decrypt" not in read
    assert len(decrypt) == (0 if world["data_keys"] else 1)
    assert all("pgp_sym_decrypt" in s and "secrets" not in s for s in decrypt)

    by_key = {entry.item_key: entry for entry in resolved}
    assert [entry.item_key for entry in resolved] == [i.item_key for i in items]

    gmail = by_key["app_connection:user/gmail"]
    assert (gmail.match, gmail.gateway_connection_id, gmail.is_ready) == (
        AccountMatch.DEFAULT,
        default.id,
        True,
    )
    assert gmail.candidates == 2

    github = by_key["secret:user/GITHUB_TOKEN"]
    assert (github.match, github.secret_id, github.is_ready) == (
        AccountMatch.CHOICE,
        custom.id,
        True,
    )
    assert github.candidates == 1
    assert by_key["secret:user/OTHER_TOKEN"].match is None

    linear = by_key["mcp_server:user/linear"]
    assert (linear.match, linear.secret_id, linear.is_ready) == (
        AccountMatch.SIGN_IN,
        expired_grant.id,
        False,  # expired, no refresh token
    )
    # The name is the account the grant signed in as, not the row's label.
    assert linear.name == "alice@example.com"
    notion = by_key["mcp_server:user/notion"]
    assert notion.match == AccountMatch.SIGN_IN and notion.is_ready is True
    assert notion.name is None

    # A server with no sign-in method is ready with no account, and stays out of the
    # claim.
    open_docs = by_key["mcp_server:user/open-docs"]
    assert (open_docs.match, open_docs.secret_id, open_docs.is_ready) == (
        None,
        None,
        True,
    )
    assert run_accounts_claim([open_docs]) == []

    assert by_key["subscription:user/claude"].match is None

    # Nothing to decrypt: one statement.
    with _count_statements() as statements:
        await service.resolve(
            organization_id=world["organization_id"],
            project_id=world["project_id"],
            artifact_id=world["artifact_id"],
            user_id=world["alice"],
            items=[entry for entry in items if entry.match_text != "linear"],
        )
    assert len(statements) == 1

    # A chosen connection beats the default, and is not ready when invalid.
    await service.upsert(
        organization_id=world["organization_id"],
        project_id=world["project_id"],
        user_id=world["alice"],
        choice=AccountChoiceUpsert(
            workflow_id=world["artifact_id"],
            item_key="app_connection:user/gmail",
            gateway_connection_id=other.id,
        ),
    )
    (chosen,) = await service.resolve(
        organization_id=world["organization_id"],
        project_id=world["project_id"],
        artifact_id=world["artifact_id"],
        user_id=world["alice"],
        items=[item("app_connection", "gmail")],
    )
    assert (chosen.match, chosen.gateway_connection_id, chosen.is_ready) == (
        AccountMatch.CHOICE,
        other.id,
        False,
    )


async def test_another_person_never_gets_alices_accounts(world):
    alice = SecretOwner.for_user(
        organization_id=world["organization_id"], user_id=world["alice"]
    )
    await _connection(alice, "gmail-main")
    await _store_grant(world, '{"grant": {"account_name": "alice@example.com"}}')
    resolved = await _service().resolve(
        organization_id=world["organization_id"],
        project_id=world["project_id"],
        artifact_id=world["artifact_id"],
        user_id=world["bob"],
        items=[
            item("app_connection", "gmail"),
            item("secret", "GITHUB_TOKEN"),
            item("mcp_server", "linear"),
        ],
    )
    assert all(
        (entry.match, entry.candidates, entry.name, entry.is_ready)
        == (None, 0, None, False)
        for entry in resolved
    )


async def test_no_items_or_no_person_reads_nothing(world):
    with _count_statements() as statements:
        assert (
            await _service().resolve(
                organization_id=world["organization_id"],
                project_id=world["project_id"],
                artifact_id=world["artifact_id"],
                user_id=world["alice"],
                items=[],
            )
            == []
        )
        (entry,) = await _service().resolve(
            organization_id=world["organization_id"],
            project_id=world["project_id"],
            artifact_id=world["artifact_id"],
            user_id=None,
            items=[item("secret", "GITHUB_TOKEN")],
        )
    assert statements == []
    assert entry.match is None


async def test_upsert_refuses_other_peoples_and_unfit_accounts(world):
    alice = SecretOwner.for_user(
        organization_id=world["organization_id"], user_id=world["alice"]
    )
    connection = await _connection(alice, "gmail-main")
    service = _service()

    def choice(**fields):
        return AccountChoiceUpsert(workflow_id=world["artifact_id"], **fields)

    with pytest.raises(ChoiceNotSupported):
        await service.upsert(
            organization_id=world["organization_id"],
            project_id=world["project_id"],
            user_id=world["alice"],
            choice=choice(
                item_key="mcp_server:user/linear", gateway_connection_id=connection.id
            ),
        )
    with pytest.raises(AccountNotYours):
        await service.upsert(
            organization_id=world["organization_id"],
            project_id=world["project_id"],
            user_id=world["bob"],
            choice=choice(
                item_key="app_connection:user/gmail",
                gateway_connection_id=connection.id,
            ),
        )
    with pytest.raises(AccountNotForItem):
        await service.upsert(
            organization_id=world["organization_id"],
            project_id=world["project_id"],
            user_id=world["alice"],
            choice=choice(
                item_key="app_connection:user/slack",
                gateway_connection_id=connection.id,
            ),
        )
    stored = await service.upsert(
        organization_id=world["organization_id"],
        project_id=world["project_id"],
        user_id=world["alice"],
        choice=choice(
            item_key="app_connection:user/gmail", gateway_connection_id=connection.id
        ),
    )
    # Deleting the account deletes the choice (the foreign key cascades).
    assert await ConnectionsDAO().delete_connection(
        project_id=None, connection_id=connection.id, owner=alice
    )
    assert (
        await service.fetch(
            project_id=world["project_id"],
            user_id=world["alice"],
            account_choice_id=stored.id,
        )
        is None
    )


async def test_the_vault_reads_a_persons_secrets_by_id_and_deletes_them_all(world):
    vault = VaultService(SecretsDAO())
    mine = await vault.create_personal_secret(
        organization_id=world["organization_id"],
        user_id=world["alice"],
        create_secret_dto=_secret(
            "github", "custom_secret", {"secret": {"format": "text", "content": "v"}}
        ),
    )
    await vault.put_personal_secret(
        organization_id=world["organization_id"],
        user_id=world["alice"],
        create_secret_dto=_secret(
            token_slug(world["token_server"]),
            "mcp_token",
            {"secret": {"format": "text", "content": "t"}},
        ),
    )
    read = await vault.list_personal_secrets_by_ids(
        organization_id=world["organization_id"],
        user_id=world["alice"],
        secret_ids=[mine.id, uuid.uuid4()],
    )
    assert [secret.id for secret in read] == [mine.id]
    assert read[0].data.secret.content == "v"
    # Bob never reads Alice's secret by its id.
    assert (
        await vault.list_personal_secrets_by_ids(
            organization_id=world["organization_id"],
            user_id=world["bob"],
            secret_ids=[mine.id],
        )
        == []
    )
    assert (
        await vault.delete_personal_secrets(
            organization_id=world["organization_id"], user_id=world["alice"]
        )
        == 2
    )


async def _store_grant(
    world, value: str, *, key: str | None = None, organization_id=None
) -> uuid.UUID:
    """Alice's sign-in to the OAuth server, stored as given: the vault would refuse a
    malformed value."""
    secret_id = uuid.uuid4()
    organization_id = organization_id or world["organization_id"]
    data_key = world["data_keys"].get(organization_id)
    if data_key is None:
        data = "pgp_sym_encrypt(:value, :key)"
        values = {"value": value, "key": key or env.agenta.crypt_key}
    else:
        used = data_key
        if key is not None:
            used = DataKey(
                id=data_key.id, organization_id=organization_id, key=bytes(KEY_BYTES)
            )
        data = ":value"
        values = {
            "value": close_value(
                data_key=used,
                secret_id=secret_id,
                owner=SecretOwner.for_user(
                    organization_id=organization_id, user_id=world["alice"]
                ),
                kind=SecretKind.OAUTH_GRANT,
                value=value,
            )
        }
    async with get_transactions_engine().session() as session:
        await session.execute(
            text(
                "INSERT INTO secrets "
                "(id, organization_id, user_id, slug, kind, data, data_key_id) "
                f"VALUES (:id, :o, :u, :slug, 'OAUTH_GRANT', {data}, :data_key_id)"
            ),
            {
                "id": secret_id,
                "o": organization_id,
                "u": world["alice"],
                "slug": grant_slug(world["oauth_server"]),
                "data_key_id": data_key.id if data_key else None,
                **values,
            },
        )
        await session.commit()
    return secret_id


async def _resolve_linear(world):
    (resolved,) = await _service().resolve(
        organization_id=world["organization_id"],
        project_id=world["project_id"],
        artifact_id=world["artifact_id"],
        user_id=world["alice"],
        items=[item("mcp_server", "linear")],
    )
    return resolved


_PAST, _FUTURE = 1_000_000_000, 32_503_680_000


@pytest.mark.parametrize(
    "grant, is_ready",
    [
        pytest.param({}, True, id="no expiry"),
        pytest.param({"expires_at": None}, True, id="null expiry"),
        pytest.param({"expires_at": _FUTURE}, True, id="not expired"),
        pytest.param({"expires_at": str(_FUTURE)}, True, id="expiry as text"),
        pytest.param({"expires_at": _FUTURE + 0.5}, True, id="expiry with a fraction"),
        pytest.param({"expires_at": 1e30}, True, id="expiry with an exponent"),
        pytest.param({"expires_at": "9" * 400}, False, id="too large, as text"),
        pytest.param({"expires_at": 10**400}, False, id="too large, as a number"),
        pytest.param({"expires_at": _PAST}, False, id="expired"),
        pytest.param({"expires_at": 0}, False, id="expired at zero"),
        pytest.param({"expires_at": -_FUTURE}, False, id="negative expiry"),
        pytest.param({"expires_at": "soon"}, False, id="malformed expiry"),
        pytest.param({"expires_at": ""}, False, id="empty expiry"),
        pytest.param({"expires_at": f"{_FUTURE}\n"}, False, id="expiry and newline"),
        pytest.param({"expires_at": True}, False, id="boolean expiry"),
        pytest.param({"expires_at": [_FUTURE]}, False, id="list expiry"),
        pytest.param(
            {"expires_at": _PAST, "refresh_token": "r"}, True, id="expired, refresh"
        ),
        pytest.param(
            {"expires_at": "soon", "refresh_token": "r"}, True, id="malformed, refresh"
        ),
        pytest.param(
            {"expires_at": _PAST, "refresh_token": ""}, False, id="empty refresh"
        ),
        pytest.param(
            {"expires_at": _PAST, "refresh_token": None}, False, id="null refresh"
        ),
    ],
)
@pytest.mark.parametrize("name", ["alice@example.com", None])
async def test_a_grant_is_ready_by_its_expiry_and_refresh_token(
    world, grant, is_ready, name
):
    if name is not None:
        grant = {**grant, "account_name": name}
    secret_id = await _store_grant(world, json.dumps({"grant": grant}))
    resolved = await _resolve_linear(world)
    assert resolved.model_dump() == {
        "item_key": "mcp_server:user/linear",
        "match": AccountMatch.SIGN_IN,
        "secret_id": secret_id,
        "gateway_connection_id": None,
        "name": name,
        "is_ready": is_ready,
        "candidates": 1,
    }


@pytest.mark.parametrize(
    "value, name",
    [
        ("{}", None),
        ("[]", None),
        ('{"grant": null}', None),
        ('{"grant": "text"}', None),
        ('{"grant": {"account_name": 7}}', "7"),
    ],
)
async def test_a_grant_of_another_shape_has_no_expiry(world, value, name):
    await _store_grant(world, value)
    resolved = await _resolve_linear(world)
    assert (resolved.match, resolved.is_ready, resolved.name) == (
        AccountMatch.SIGN_IN,
        True,
        name,
    )


async def test_a_sign_in_of_another_organization_is_never_used(world):
    await _store_grant(
        world, '{"grant": {}}', organization_id=world["other_organization_id"]
    )
    resolved = await _resolve_linear(world)
    assert (resolved.match, resolved.candidates, resolved.is_ready) == (None, 0, False)


@pytest.mark.parametrize(
    "value, key",
    [
        ("access-token-1", None),
        ('{"grant": {"expires_at": NaN, "account_name": "access-token-1"}}', None),
        ('{"grant": {"refresh_token": Infinity, "x": "access-token-1"}}', None),
        ('{"grant": {"access_token": "access-token-1"}}', "another key"),
        ("[" * 100_000, None),
    ],
    ids=["not json", "nan", "infinity", "another key", "too deep"],
)
async def test_a_grant_that_does_not_open_is_unreadable(world, value, key):
    await _store_grant(world, value, key=key)
    with pytest.raises(AccountDataUnreadable) as raised:
        await _resolve_linear(world)
    _shows_no_secret(raised.value)


@pytest.mark.parametrize("world", ["old format"], indirect=True)
async def test_a_failed_decryption_statement_hides_the_key(world, monkeypatch):
    await _store_grant(world, '{"grant": {}}')
    monkeypatch.setattr(
        secrets_dao_module,
        "DECRYPT_OLD_FORMAT_SQL",
        "SELECT CAST(:key AS text), CAST(:values AS bytea[]) FROM no_such_table",
    )
    with pytest.raises(AccountStorageError) as raised:
        await _resolve_linear(world)
    _shows_no_secret(raised.value)


async def test_a_stored_item_account_does_not_print_its_grant():
    stored = StoredItemAccount(
        account=ItemAccount(item_key="mcp_server:user/linear"), grant="access-token-1"
    )
    assert "access-token-1" not in repr(stored)


def _shows_no_secret(error: Exception) -> None:
    assert error.__cause__ is None and error.__suppress_context__
    shown = "".join(traceback.format_exception(error))
    assert env.agenta.crypt_key not in shown
    assert "access-token-1" not in shown


@pytest.mark.parametrize(
    "value, key",
    [
        ("not json", None),
        # Does not open.
        ('{"grant": {}}', "another key"),
    ],
)
async def test_a_corrupt_grant_never_fails_the_run(world, monkeypatch, value, key):
    import oss.src.core.account_choices.policy as policy_module
    import oss.src.core.account_choices.service as service_module
    from oss.src.core.account_choices.claims import sign_run_accounts
    from oss.tests.pytest.utils.principals import make_envelope

    await _store_grant(world, value, key=key)
    monkeypatch.setattr(
        policy_module.env.agenta.access, "personal_accounts_enabled", True
    )
    monkeypatch.setattr(service_module, "_account_choices_service", _service())
    envelope = make_envelope(
        kind="human",
        principal_id=world["alice"],
        organization_id=world["organization_id"],
        project_id=world["project_id"],
    )
    assert (
        await sign_run_accounts(
            envelope=envelope,
            items=[item("mcp_server", "linear"), item("secret", "GITHUB_TOKEN")],
            artifact_id=world["artifact_id"],
        )
        is None
    )
    # No log line may carry the crypt key.
    import oss.src.core.account_choices.claims as claims_module

    lines = []

    def record(event, **fields):
        lines.append((event, fields))

    recorder = SimpleNamespace(error=record, warning=record, info=record)
    monkeypatch.setattr(claims_module, "log", recorder)
    monkeypatch.setattr(service_module, "log", recorder)
    await sign_run_accounts(
        envelope=envelope,
        items=[item("mcp_server", "linear")],
        artifact_id=world["artifact_id"],
    )
    # The service says whose account it is, and the claim says what the run leaves out.
    (_, owner), (_, left_out) = lines
    assert owner == {
        "organization_id": str(world["organization_id"]),
        "user_id": str(world["alice"]),
    }
    assert left_out == {}
    assert env.agenta.crypt_key not in repr(lines) and value not in repr(lines)


@pytest.mark.parametrize("world", ["new format"], indirect=True)
async def test_a_sign_in_that_only_the_settings_refuse_fails_the_run(
    world, monkeypatch
):
    import oss.src.core.account_choices.policy as policy_module
    import oss.src.core.account_choices.service as service_module
    from oss.src.core.account_choices.claims import sign_run_accounts
    from oss.tests.pytest.utils.principals import make_envelope

    await _store_grant(world, '{"grant": {}}')
    async with get_transactions_engine().session() as session:
        await session.execute(
            text(
                "UPDATE secret_data_keys SET master_key_name = 'local:another' "
                "WHERE organization_id = :o"
            ),
            {"o": world["organization_id"]},
        )
    monkeypatch.setattr(
        policy_module.env.agenta.access, "personal_accounts_enabled", True
    )
    monkeypatch.setattr(service_module, "_account_choices_service", _service())
    # Not a run without the person's accounts: their sign-in is not lost.
    with pytest.raises(MasterKeyNotAccepted):
        await sign_run_accounts(
            envelope=make_envelope(
                kind="human",
                principal_id=world["alice"],
                organization_id=world["organization_id"],
                project_id=world["project_id"],
            ),
            items=[item("mcp_server", "linear")],
            artifact_id=world["artifact_id"],
        )
