"""The command that replaces data keys (`entrypoints/secret_data_keys.py`), on a real
Postgres and a real Redis. Google Cloud KMS is a stand-in, and every secret is made up."""

import asyncio
import base64
import os
import traceback
from uuid import uuid4

import pytest
from asyncpg import InvalidPasswordError, TooManyConnectionsError
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

import entrypoints.secret_data_keys as command
import oss.src.core.secrets.data_keys as data_keys
import oss.src.dbs.postgres.secrets.data_key_replacement as replacement_module
from oss.src.core.secrets.context import set_crypt_key
from oss.src.core.secrets.data_keys import DataKeyRing
from oss.src.core.secrets.dtos import SecretOwner
from oss.src.core.secrets.enums import SecretOwnerKind
from oss.src.core.secrets.master_keys import _crc32c
from oss.src.core.secrets.services import VaultService
from oss.src.core.secrets.types import (
    MasterKeyMisconfigured,
    SecretDoesNotOpen,
    SecretStorageError,
)
from oss.src.dbs.postgres.secrets.data_key_replacement import (
    DatabaseLogsParameters,
    DataKeyReplacement,
    ReplacementNotFinished,
)
from oss.src.utils.env import env
from oss.tests.pytest.integration.secrets.test_secret_data_keys import (
    CRYPT_KEY,
    HEADER_UPDATE,
    NEW_VALUE,
    VALUE,
    _crypt_key,  # noqa: F401
    _entry_name,
    _no_events,  # noqa: F401
    _payload,
    _provider_key,
    _update,
    _value,
    database,  # noqa: F401
    engine,  # noqa: F401
    redis,  # noqa: F401
    refusals,  # noqa: F401
    world,  # noqa: F401
)
from oss.tests.pytest.utils.fake_kms import KMS_NAME, kms_error

# The imported fixtures are the parameters of the tests.
# ruff: noqa: F811

pytestmark = pytest.mark.integration

NEW_CRYPT_KEY = "the second crypt key of the data key tests, long enough"
OWNERS = ["project", "organization", "user"]


@pytest.fixture
def run(world, capsys, monkeypatch):
    """One run of the command, as a process of its own: the exit code and the lines."""

    async def run(
        *argv, kms=False, local_key_allowed=False, crypt_key=CRYPT_KEY, former=""
    ):
        settings = {
            "secrets_kms_key_name": KMS_NAME if kms else "",
            "secrets_local_key_allowed": local_key_allowed,
            "crypt_key": crypt_key,
            "crypt_key_former": former,
        }
        for name, value in settings.items():
            monkeypatch.setattr(env.agenta, name, value)
        monkeypatch.setattr(
            data_keys, "KmsMasterKey", lambda *, name: world.kms.master_key()
        )
        capsys.readouterr()
        code = await command.run(command._parse_args(argv), engine=world.engine)
        output = "".join(capsys.readouterr())
        for secret in (VALUE, NEW_VALUE, CRYPT_KEY, NEW_CRYPT_KEY):
            assert secret not in output
        return code, output

    return run


async def _store_one_per_owner(world, dao) -> dict:
    return {
        kind: await dao.create(
            owner=world.owner(kind), create_secret_dto=_payload(kind, f"{VALUE}-{kind}")
        )
        for kind in OWNERS
    }


async def _assert_values(world, dao, stored) -> None:
    for kind, created in stored.items():
        found = await dao.get_by_id(owner=world.owner(kind), secret_id=created.id)
        assert _value(found) == f"{VALUE}-{kind}"
        assert found.header == created.header


async def _data_keys(world):
    return await world.run(
        "SELECT organization_id, id, master_key_name FROM secret_data_keys"
    )


async def _add_old_row(world, secret_id=None, value="not encrypted", project=None):
    """A row in the old format that no AGENTA_CRYPT_KEY opens."""
    secret_id = secret_id or uuid4()
    await world.run(
        "INSERT INTO secrets (id, slug, kind, data, project_id) "
        "VALUES (:id, :slug, 'PROVIDER_KEY', :data, :project)",
        id=secret_id,
        slug=f"s-{secret_id.hex[:8]}",
        data=value.encode(),
        project=project or world.project,
    )
    return secret_id


# -- the moves ---------------------------------------------------------------------------


async def test_replace_moves_every_owner_and_a_second_run_gives_new_keys(world, run):
    stored = await _store_one_per_owner(world, world.former_dao())
    before = await world.run("SELECT id, updated_at FROM secrets ORDER BY id")

    code, output = await run("status")
    assert code == 0
    assert "old format: 3, of which 3 are readable" in output
    assert "new format: 0" in output and "Data keys: 0" in output

    code, output = await run("replace")
    assert code == 0 and "moved 3 secrets" in output
    [(organization, first, name)] = await _data_keys(world)
    assert organization == world.organization and name.startswith("local:")
    assert f"master key {name}" in output
    assert {row.data_key_id for row in await world.rows()} == {first}
    await _assert_values(world, world.dao(kms=False), stored)

    sealed = {row.id: row.data for row in await world.rows()}
    assert (await run("replace"))[0] == 0
    [(_, second, _)] = await _data_keys(world)
    assert second != first
    for row in await world.rows():
        assert row.data_key_id == second and row.data != sealed[row.id]
    await _assert_values(world, world.dao(kms=False), stored)
    # The move is not an edit of the secret.
    assert await world.run("SELECT id, updated_at FROM secrets ORDER BY id") == before

    code, output = await run("status")
    assert "old format: 0, of which 0 are readable" in output
    assert f"local master key {name}: 1 data keys, 3 secrets" in output


async def test_the_move_to_kms_and_back(world, run, refusals):
    stored = await _store_one_per_owner(world, world.former_dao())
    moving = {"kms": True, "local_key_allowed": True}

    assert (await run("replace", **moving))[0] == 0
    [(_, _, name)] = await _data_keys(world)
    assert name == KMS_NAME
    await _assert_values(world, world.dao(), stored)
    code, output = await run("status", kms=True)
    assert f"KMS master key {KMS_NAME}: 1 data keys, 3 secrets" in output

    # Next to KMS, the local master key needs the setting.
    with pytest.raises(MasterKeyMisconfigured, match="LOCAL_KEY_ALLOWED=true"):
        await run("replace", "--master-key", "local", kms=True)
    with pytest.raises(MasterKeyMisconfigured, match="KMS_KEY_NAME is not set"):
        await run("replace")
    assert len(refusals) == 2
    assert "LOCAL_KEY_ALLOWED=true" in refusals[0]["reason"]
    assert "KMS_KEY_NAME is not set" in refusals[1]["reason"]
    assert [row[2] for row in await _data_keys(world)] == [KMS_NAME]

    assert (await run("replace", "--master-key", "local", **moving))[0] == 0
    [(_, _, name)] = await _data_keys(world)
    assert name.startswith("local:")
    await _assert_values(world, world.dao(kms=False), stored)


async def test_one_organization_and_all_organizations(world, run):
    other, _ = await world.new_organization()
    await _store_one_per_owner(world, world.former_dao())

    code, output = await run("replace", "--organization", str(other))
    assert code == 0 and "moved 0 secrets" in output
    assert [row[0] for row in await _data_keys(world)] == [other]
    assert all(row.data_key_id is None for row in await world.rows())

    code, output = await run("replace")
    assert code == 0 and "Done: 2 of 2 organizations" in output
    assert {row[0] for row in await _data_keys(world)} == {other, world.organization}

    code, output = await run("replace", "--organization", str(uuid4()))
    assert code == 1 and "does not exist" in output


async def test_the_cache_of_the_organization_is_cleared(world, run, redis, monkeypatch):
    monkeypatch.setattr(env.agenta.api.caching, "enabled", True)
    monkeypatch.setattr(env.agenta, "crypt_key", CRYPT_KEY)
    dao = world.dao(kms=False)
    await dao.create(owner=world.owner("project"), create_secret_dto=_provider_key())
    await VaultService(dao)._effective_entry(project_id=world.project)
    assert await redis.exists(await _entry_name(redis, world.project))
    assert (await run("replace"))[0] == 0
    assert not [key async for key in redis.scan_iter(f"*{world.project}*")]


# -- the step of the migration job -----------------------------------------------------------


@pytest.fixture
def move(world, capsys):
    """One run of the step, as a process of its own: the lines it prints."""

    async def move(*, kms=False, local_key_allowed=False, crypt_key=CRYPT_KEY):
        ring = DataKeyRing(
            crypt_key=crypt_key,
            kms=world.kms.master_key() if kms else None,
            local_key_allowed=local_key_allowed,
        )
        capsys.readouterr()
        await command.move_old_format(ring=ring, engine=world.engine)
        output = "".join(capsys.readouterr())
        for secret in (VALUE, NEW_VALUE, CRYPT_KEY, NEW_CRYPT_KEY):
            assert secret not in output
        return output

    return move


async def _project_owner(world) -> SecretOwner:
    _, project = await world.new_organization()
    return SecretOwner(kind=SecretOwnerKind.PROJECT, id=project)


@pytest.mark.parametrize("next_to_kms", [False, True])
async def test_the_job_moves_every_old_secret_once(world, move, next_to_kms):
    settings = {"kms": next_to_kms, "local_key_allowed": next_to_kms}
    stored = await _store_one_per_owner(world, world.former_dao())
    await _project_owner(world)
    before = await world.run("SELECT id, updated_at FROM secrets ORDER BY id")

    assert "moved 3 secrets" in await move(**settings)
    # An organization without secrets gets its data key with the first one. The first data
    # key under KMS needs the command.
    [(organization, data_key_id, name)] = await _data_keys(world)
    assert organization == world.organization and name.startswith("local:")
    assert {row.data_key_id for row in await world.rows()} == {data_key_id}
    assert await world.run("SELECT id, updated_at FROM secrets ORDER BY id") == before
    # The former release reads what the job wrote.
    await _assert_values(world, world.former_dao(), stored)

    rows = await world.rows()
    assert await move(**settings) == ""
    assert (await world.rows(), len(await _data_keys(world))) == (rows, 1)


async def test_a_second_run_changes_only_organizations_with_an_old_secret(world, move):
    await _store_one_per_owner(world, world.former_dao())
    await move()
    [(_, first, _)] = await _data_keys(world)
    # A process of the former release stores one more during the upgrade.
    owner = await _project_owner(world)
    late = await world.former_dao().create(
        owner=owner, create_secret_dto=_provider_key()
    )
    assert "Done: 1 of 1 organizations" in await move()
    assert first in {row[1] for row in await _data_keys(world)}
    assert all(row.data_key_id for row in await world.rows())
    found = await world.dao(kms=False).get_by_id(owner=owner, secret_id=late.id)
    assert _value(found) == VALUE


async def test_the_job_moves_to_kms_when_a_data_key_is_there(world, move, run):
    await _store_one_per_owner(world, world.former_dao())
    moving = {"kms": True, "local_key_allowed": True}
    await run("replace", **moving)
    await world.former_dao().create(
        owner=await _project_owner(world), create_secret_dto=_provider_key()
    )
    await move(**moving)
    assert [row[2] for row in await _data_keys(world)] == [KMS_NAME, KMS_NAME]


@pytest.mark.parametrize("crypt_key", ["", "replace-me", NEW_CRYPT_KEY])
async def test_the_job_fails_when_the_crypt_key_opens_nothing(
    world, move, crypt_key, refusals
):
    stored = await _store_one_per_owner(world, world.former_dao())
    before = await world.rows()
    with pytest.raises(MasterKeyMisconfigured, match="AGENTA_CRYPT_KEY"):
        await move(crypt_key=crypt_key)
    assert (await world.rows(), await _data_keys(world)) == (before, [])

    # The same after the move, when only local data keys are there.
    await move()
    with pytest.raises(MasterKeyMisconfigured, match="AGENTA_CRYPT_KEY"):
        await move(crypt_key=crypt_key)
    await _assert_values(world, world.dao(kms=False), stored)
    reasons = [line["reason"] for line in refusals]
    assert len(reasons) == 2 and all("AGENTA_CRYPT_KEY" in line for line in reasons)
    if crypt_key == NEW_CRYPT_KEY:
        assert reasons == [
            "AGENTA_CRYPT_KEY opens no stored secret",
            "AGENTA_CRYPT_KEY opens no stored data key",
        ]


async def test_the_job_passes_after_lost_secrets_are_deleted(world, move):
    await _store_one_per_owner(world, world.former_dao())
    with pytest.raises(MasterKeyMisconfigured):
        await move(crypt_key=NEW_CRYPT_KEY)
    await world.run("DELETE FROM secrets")
    assert await move(crypt_key=NEW_CRYPT_KEY) == ""


async def test_a_lost_former_key_costs_only_the_secrets_it_protects(world, move):
    """The SQL of the upgrade page: another organization has a readable secret."""
    await _store_one_per_owner(world, world.former_dao())
    await move()
    owner = await _project_owner(world)
    with set_crypt_key(crypt_key=NEW_CRYPT_KEY):
        created = await world.former_dao(crypt_key=NEW_CRYPT_KEY).create(
            owner=owner, create_secret_dto=_provider_key(NEW_VALUE)
        )
    with pytest.raises(MasterKeyMisconfigured, match="opens no stored data key"):
        await move(crypt_key=NEW_CRYPT_KEY)

    await world.run(
        "DELETE FROM secrets WHERE data_key_id IN "
        "(SELECT id FROM secret_data_keys WHERE master_key_name LIKE 'local:%')"
    )
    await world.run("DELETE FROM secret_data_keys WHERE master_key_name LIKE 'local:%'")
    await move(crypt_key=NEW_CRYPT_KEY)
    with set_crypt_key(crypt_key=NEW_CRYPT_KEY):
        [found] = await world.dao(kms=False, crypt_key=NEW_CRYPT_KEY).list(owner=owner)
    assert (found.id, _value(found)) == (created.id, NEW_VALUE)


async def test_the_job_leaves_and_names_an_unreadable_secret(world, move):
    stored = await _store_one_per_owner(world, world.former_dao())
    in_the_same = await _add_old_row(world)
    alone = await _add_old_row(world, project=(await _project_owner(world)).id)
    output = await move()
    assert str(in_the_same) in output and str(alone) in output
    assert "Done: 1 of 1 organizations" in output
    await _assert_values(world, world.dao(kms=False), stored)
    # The next upgrade names them again, and gives nobody a new data key.
    keys = await _data_keys(world)
    assert str(alone) in await move()
    assert await _data_keys(world) == keys


async def test_with_kms_only_the_job_reads_no_old_secret(world, move):
    await _store_one_per_owner(world, world.former_dao())
    before = await world.rows()
    assert await move(kms=True) == ""
    assert await world.rows() == before


async def test_an_upgrade_goes_on_when_not_every_secret_moves(world, move, monkeypatch):
    stored = await _store_one_per_owner(world, world.former_dao())

    async def refuses(_connection):
        raise DatabaseLogsParameters()

    with monkeypatch.context() as patch:
        patch.setattr(replacement_module, "_log_no_parameters", refuses)
        output = await move()
    assert "Not every stored secret moved" in output and "parameters" in output

    for error in (
        SecretStorageError(),
        TimeoutError(),
        ConnectionRefusedError(),
        TooManyConnectionsError(CRYPT_KEY),
    ):

        async def fails(*_args, _error=error, **_keys):
            raise _error

        with monkeypatch.context() as patch:
            patch.setattr(DataKeyReplacement, "status", fails)
            assert "Not every stored secret moved" in await move()

    async def not_finished(*_args, **_keys):
        raise ReplacementNotFinished("a reason")

    with monkeypatch.context() as patch:
        patch.setattr(DataKeyReplacement, "replace", not_finished)
        output = await move()
    assert "Not every stored secret moved" in output and "a reason" in output
    assert await _data_keys(world) == []
    await _assert_values(world, world.dao(kms=False), stored)
    await move()
    await _assert_values(world, world.dao(kms=False), stored)


# -- a changed AGENTA_CRYPT_KEY ------------------------------------------------------------


async def test_mixed_rows_after_a_changed_crypt_key(world, run):
    """Local data keys and values in the old format under the former value, and values in
    the old format under the new one."""
    old = world.former_dao()
    stored = await _store_one_per_owner(world, old)
    await run("replace")
    other, other_project = await world.new_organization()
    owner = SecretOwner(kind=SecretOwnerKind.PROJECT, id=other_project)
    former_row = await old.create(owner=owner, create_secret_dto=_provider_key())
    new = world.dao(kms=False, crypt_key=NEW_CRYPT_KEY)
    with set_crypt_key(crypt_key=NEW_CRYPT_KEY):
        new_row = await world.former_dao(crypt_key=NEW_CRYPT_KEY).create(
            owner=owner, create_secret_dto=_provider_key(NEW_VALUE)
        )

    # Without the former value, nothing changes.
    before = await world.rows()
    with pytest.raises(MasterKeyMisconfigured, match="AGENTA_CRYPT_KEY_FORMER"):
        await run("replace", crypt_key=NEW_CRYPT_KEY)
    assert await world.rows() == before

    changed = {"crypt_key": NEW_CRYPT_KEY, "former": CRYPT_KEY}
    assert "2, of which 2 are readable" in (await run("status", **changed))[1]
    code, output = await run("replace", **changed)
    assert code == 0, output
    with set_crypt_key(crypt_key=NEW_CRYPT_KEY):
        await _assert_values(world, new, stored)
        assert {s.id: _value(s) for s in await new.list(owner=owner)} == {
            former_row.id: VALUE,
            new_row.id: NEW_VALUE,
        }
    assert len({row[2] for row in await _data_keys(world)}) == 1


async def test_the_former_value_can_be_the_placeholder(world, run):
    with set_crypt_key(crypt_key="replace-me"):
        created = await world.former_dao().create(
            owner=world.owner("project"), create_secret_dto=_provider_key()
        )
    assert (await run("replace", former="replace-me"))[0] == 0
    found = await world.dao(kms=False).get_by_id(
        owner=world.owner("project"), secret_id=created.id
    )
    assert _value(found) == VALUE


async def test_a_wrong_crypt_key_creates_no_data_key(world, run):
    await world.new_organization()
    await _store_one_per_owner(world, world.former_dao())
    with pytest.raises(MasterKeyMisconfigured, match="opens no stored secret"):
        await run("replace", crypt_key=NEW_CRYPT_KEY)
    assert await _data_keys(world) == []


# -- values that do not open -----------------------------------------------------------------


async def test_an_unreadable_old_row_stays_and_the_others_move(world, run):
    stored = await _store_one_per_owner(world, world.former_dao())
    broken = await _add_old_row(world)
    assert "4, of which 3 are readable" in (await run("status"))[1]
    code, output = await run("replace")
    assert code == 0 and "moved 3 secrets" in output and str(broken) in output
    [(data, data_key_id)] = await world.run(
        "SELECT data, data_key_id FROM secrets WHERE id = :id", id=broken
    )
    assert data == b"not encrypted" and data_key_id is None
    await _assert_values(world, world.dao(kms=False), stored)
    assert "1, of which 0 are readable" in (await run("status"))[1]


async def test_an_organization_without_a_readable_secret_gets_no_data_key(
    world, run, refusals
):
    _, project = await world.new_organization()
    broken = await _add_old_row(world, project=project)
    await _store_one_per_owner(world, world.former_dao())
    code, output = await run("replace")
    assert code == 1 and "None of its secrets opens" in output and str(broken) in output
    [refusal] = refusals
    assert refusal["secret_ids"] == [str(broken)]
    assert [row[0] for row in await _data_keys(world)] == [world.organization]


async def test_a_damaged_new_value_blocks_until_it_is_deleted(world, run, refusals):
    dao = world.dao(kms=False)
    stored = await _store_one_per_owner(world, dao)
    await run("replace")
    damaged = await dao.create(
        owner=world.owner("project"), create_secret_dto=_provider_key()
    )
    await world.run("UPDATE secrets SET data = 'x' WHERE id = :id", id=damaged.id)
    before, keys = await world.rows(), await _data_keys(world)
    code, output = await run("replace")
    assert code == 1 and str(damaged.id) in output
    assert refusals.pop()["secret_ids"] == [str(damaged.id)]
    assert str(stored["project"].id) not in output
    assert (await world.rows(), await _data_keys(world)) == (before, keys)

    await world.dao(kms=False).delete(
        owner=world.owner("project"), secret_id=damaged.id
    )
    assert (await run("replace"))[0] == 0
    assert await _data_keys(world) != keys
    await _assert_values(world, world.dao(kms=False), stored)


async def test_a_value_copied_from_another_row_is_not_encrypted_again(world, run):
    dao = world.dao(kms=False)
    stored = await _store_one_per_owner(world, dao)
    await run("replace")
    await world.run(
        "UPDATE secrets SET data = (SELECT data FROM secrets WHERE id = :a) WHERE id = :b",
        a=stored["organization"].id,
        b=stored["project"].id,
    )
    code, output = await run("replace")
    assert code == 1 and str(stored["project"].id) in output


async def test_a_damaged_data_key_can_be_replaced_after_its_secrets_are_deleted(
    world, run
):
    dao = world.dao(kms=False)
    created = await dao.create(
        owner=world.owner("project"), create_secret_dto=_provider_key()
    )
    await run("replace")
    await world.run("UPDATE secret_data_keys SET wrapped_key = 'x'")
    code, output = await run("replace")
    assert code == 1 and "does not open with the master key" in output

    await world.dao(kms=False).delete(
        owner=world.owner("project"), secret_id=created.id
    )
    assert (await run("replace"))[0] == 0
    await world.dao(kms=False).create(
        owner=world.owner("project"), create_secret_dto=_provider_key()
    )


async def test_a_data_key_under_an_even_older_key_is_not_called_damaged(world, run):
    """AGENTA_CRYPT_KEY changed twice, and the first change reached only one organization."""
    other, _ = await world.new_organization()
    await _store_one_per_owner(world, world.former_dao())
    organizations = ("--organization", str(world.organization))
    await run("replace", *organizations)
    second = {"crypt_key": NEW_CRYPT_KEY, "former": CRYPT_KEY}
    await run("replace", "--organization", str(other), **second)
    before = (await world.rows(), await _data_keys(world))
    assert len({name for _, _, name in before[1]}) == 2
    third = "the third crypt key of the data key tests, long enough"

    code, output = await run(
        "replace", *organizations, crypt_key=third, former=NEW_CRYPT_KEY
    )
    [data_key_id] = [row[1] for row in before[1] if row[0] == world.organization]
    assert code == 1 and "The settings do not accept the master key" in output
    assert str(data_key_id) in output and "Do not delete" in output
    assert "does not open with the master key" not in output
    assert (await world.rows(), await _data_keys(world)) == before

    code, _ = await run("replace", *organizations, crypt_key=third, former=CRYPT_KEY)
    assert code == 0


async def test_with_kms_only_an_old_value_is_not_read(world, run):
    """After the move, an old value is refused, also by the command. `status` counts it."""
    await world.dao().create(
        owner=world.owner("organization"), create_secret_dto=_provider_key()
    )
    [(old_value,)] = await world.run(
        "SELECT pgp_sym_encrypt('{}', CAST(:key AS TEXT))", key=CRYPT_KEY
    )
    secret_id = await _add_old_row(world)
    await world.run(
        "UPDATE secrets SET data = :data WHERE id = :id", data=old_value, id=secret_id
    )
    before = await world.rows()
    code, output = await run("replace", kms=True)
    assert code == 1 and "settings do not accept" in output
    assert await world.rows() == before
    assert "1, of which 1 are readable" in (await run("status", kms=True))[1]


# -- failures --------------------------------------------------------------------------------


async def test_a_failure_in_the_middle_leaves_each_organization_whole(
    world, run, monkeypatch
):
    other, other_project = await world.new_organization()
    dao = world.former_dao()
    stored = await _store_one_per_owner(world, dao)
    owner = SecretOwner(kind=SecretOwnerKind.PROJECT, id=other_project)
    for _ in range(2):
        await dao.create(owner=owner, create_secret_dto=_provider_key())

    write = DataKeyReplacement._write

    async def fails_after_the_write(self, connection, rows, values, **keys):
        await write(self, connection, rows, values, **keys)
        if rows[0].project_id == other_project:
            await connection.execute(text("SELECT 1/0"))

    with monkeypatch.context() as patch:
        patch.setattr(DataKeyReplacement, "_write", fails_after_the_write)
        code, output = await run("replace")
    assert code == 1 and "1 NOT finished" in output
    assert [row[0] for row in await _data_keys(world)] == [world.organization]
    await _assert_values(world, world.dao(kms=False), stored)
    found = await world.dao(kms=False).list(owner=owner)
    assert [_value(secret) for secret in found] == [VALUE, VALUE]

    assert (await run("replace"))[0] == 0
    assert {row[0] for row in await _data_keys(world)} == {world.organization, other}
    assert len(await world.dao(kms=False).list(owner=owner)) == 2


async def test_kms_stops_answering_in_the_middle(world, run):
    for _ in range(2):
        await world.new_organization()
    stored = await _store_one_per_owner(world, world.former_dao())
    moving = {"kms": True, "local_key_allowed": True}
    # Each organization needs two requests here, and a failed one is sent twice.
    answered = []

    def fails_later(request):
        answered.append(request)
        return kms_error(503, "UNAVAILABLE")(request) if len(answered) > 2 else None

    world.kms.failure = fails_later
    code, output = await run("replace", **moving)
    assert code == 1 and "Stopped at organization 2 of 3" in output
    assert len(await _data_keys(world)) == 1
    world.kms.failure = None
    await _assert_values(world, world.dao(local_key_allowed=True), stored)
    assert (await run("replace", **moving))[0] == 0
    await _assert_values(world, world.dao(), stored)


async def test_a_stored_data_key_that_differs_saves_nothing(
    world, run, monkeypatch, refusals
):
    await _store_one_per_owner(world, world.former_dao())
    before = await world.rows()
    write = DataKeyReplacement._write

    async def then_changes_the_data_key(self, connection, *args, **keys):
        await write(self, connection, *args, **keys)
        await connection.execute(text("UPDATE secret_data_keys SET wrapped_key = 'x'"))

    monkeypatch.setattr(DataKeyReplacement, "_write", then_changes_the_data_key)
    code, output = await run("replace")
    assert code == 1 and "stored data key differs" in output
    assert (await world.rows(), await _data_keys(world)) == (before, [])
    [refusal] = refusals
    assert refusal["organization_id"] == str(world.organization)


async def test_every_replacement_writes_one_log_line(world, run, monkeypatch):
    lines = []

    class Log:
        @staticmethod
        def info(message, **fields):
            lines.append({"message": message, **fields})

    await _store_one_per_owner(world, world.former_dao())
    monkeypatch.setattr(replacement_module, "log", Log)
    await run("replace")
    [(_, data_key_id, _)] = await _data_keys(world)
    assert lines == [
        {
            "message": "[secrets] data key replaced",
            "former_data_key_id": None,
            "data_key_id": str(data_key_id),
            "organization_id": str(world.organization),
            "secrets": 3,
            "unreadable": 0,
            "workload": "secret-data-keys",
        },
    ]


async def test_a_new_data_key_that_comes_back_different_saves_nothing(world, run):
    await _store_one_per_owner(world, world.former_dao())
    before = await world.rows()
    other = os.urandom(32)
    # The answer to every decrypt: another key, with a checksum that fits.
    world.kms.change_answer = {
        "plaintext": base64.b64encode(other).decode(),
        "plaintextCrc32c": _crc32c(other),
    }
    code, output = await run("replace", kms=True, local_key_allowed=True)
    assert code == 1 and "Stopped at organization 1 of 1" in output
    assert (await world.rows(), await _data_keys(world)) == (before, [])


async def test_a_value_that_differs_after_the_write_saves_nothing(
    world, run, monkeypatch, refusals
):
    stored = await _store_one_per_owner(world, world.former_dao())
    await run("replace")
    before, keys = await world.rows(), await _data_keys(world)
    write = DataKeyReplacement._write

    async def wrong_value(self, connection, rows, values, **keys):
        changed = {**values, stored["user"].id: values[stored["user"].id] + " "}
        await write(self, connection, rows, changed, **keys)

    monkeypatch.setattr(DataKeyReplacement, "_write", wrong_value)
    code, output = await run("replace")
    assert code == 1 and "check after the encryption failed" in output
    assert str(stored["user"].id) in output
    assert str(stored["project"].id) not in output
    [refusal] = refusals
    assert refusal["workload"] == "secret-data-keys"
    assert refusal["organization_id"] == str(world.organization)
    assert refusal["secret_ids"] == [str(stored["user"].id)]
    assert (await world.rows(), await _data_keys(world)) == (before, keys)


async def test_a_database_error_quotes_no_key_and_no_value(world, monkeypatch):
    await _store_one_per_owner(world, world.former_dao())
    ring = DataKeyRing(crypt_key=CRYPT_KEY)
    replacement = DataKeyReplacement(engine=world.engine, ring=ring)
    lines = []

    class Log:
        @staticmethod
        def error(message, **fields):
            lines.append(f"{message} {fields}")

    monkeypatch.setattr(replacement_module, "log", Log)
    monkeypatch.setattr(
        replacement_module, "DECRYPT_OLD_FORMAT_SQL", "SELECT no_such_function(:key)"
    )
    with pytest.raises(SecretStorageError) as caught:
        await replacement.status()
    shown = "".join(traceback.format_exception(caught.value)) + "".join(lines)
    assert "42883" in shown
    assert VALUE not in shown and CRYPT_KEY not in shown


# -- writes at the same time ---------------------------------------------------------------


@pytest.fixture
def pause(monkeypatch):
    """Stops the replacement after it read the secrets, until the test lets it go on."""

    class Pause:
        reached = asyncio.Event()
        go_on = asyncio.Event()

    write = DataKeyReplacement._write

    async def paused(self, *args, **keys):
        Pause.reached.set()
        await asyncio.wait_for(Pause.go_on.wait(), 10)
        await write(self, *args, **keys)

    monkeypatch.setattr(DataKeyReplacement, "_write", paused)
    return Pause


async def test_a_new_secret_during_the_first_move_moves_too(world, run, pause):
    # A process of the former release, during the upgrade.
    dao = world.former_dao()
    owner = world.owner("project")
    first = await dao.create(owner=owner, create_secret_dto=_provider_key())
    running = asyncio.ensure_future(run("replace"))
    await asyncio.wait_for(pause.reached.wait(), 10)
    second = await dao.create(owner=owner, create_secret_dto=_provider_key(NEW_VALUE))
    assert [row.data_key_id for row in await world.rows()] == [None, None]
    pause.go_on.set()
    code, output = await running
    assert code == 0, output
    [(_, data_key_id, _)] = await _data_keys(world)
    assert {row.data_key_id for row in await world.rows()} == {data_key_id}
    found = {s.id: _value(s) for s in await world.dao(kms=False).list(owner=owner)}
    assert found == {first.id: VALUE, second.id: NEW_VALUE}


@pytest.mark.parametrize("moved_before", [False, True])
async def test_an_edit_during_the_move_is_kept(world, run, pause, moved_before):
    owner = world.owner("project")
    dao = world.former_dao()
    created = await dao.create(owner=owner, create_secret_dto=_provider_key())
    if moved_before:
        pause.go_on.set()
        assert (await run("replace"))[0] == 0
        pause.reached.clear()
        pause.go_on.clear()

    running = asyncio.ensure_future(run("replace"))
    await asyncio.wait_for(pause.reached.wait(), 10)
    edit = asyncio.ensure_future(
        dao.update(
            owner=owner,
            secret_id=created.id,
            update_secret_dto=_update("project", NEW_VALUE),
        )
    )
    await asyncio.sleep(0.3)
    assert not edit.done(), "the edit waits for the locks"
    pause.go_on.set()
    code, output = await running
    assert code == 0, output
    assert _value(await edit) == NEW_VALUE
    [(_, _, data_key_id)] = await world.rows()
    assert data_key_id == (await _data_keys(world))[0][1]
    found = await world.dao(kms=False).get_by_id(owner=owner, secret_id=created.id)
    assert _value(found) == NEW_VALUE


async def test_two_runs_at_once_leave_one_data_key(world):
    stored = await _store_one_per_owner(world, world.former_dao())

    async def replace():
        ring = DataKeyRing(crypt_key=CRYPT_KEY)
        return await DataKeyReplacement(engine=world.engine, ring=ring).replace(
            world.organization,
            master_key=await ring.master_key_for_replacement(local=False),
        )

    results = await asyncio.gather(*(replace() for _ in range(3)))
    assert [moved.secrets for moved in results] == [3, 3, 3]
    assert len(await _data_keys(world)) == 1
    await _assert_values(world, world.dao(kms=False), stored)


async def test_an_organization_that_never_rests_is_reported(world, monkeypatch):
    await _store_one_per_owner(world, world.former_dao())
    ring = DataKeyRing(crypt_key=CRYPT_KEY)
    replacement = DataKeyReplacement(engine=world.engine, ring=ring)

    async def always_changed(*_args, **_keys):
        raise replacement_module._ChangedMeanwhile()

    monkeypatch.setattr(replacement, "_lock", always_changed)
    with pytest.raises(ReplacementNotFinished, match="Run the command again"):
        await replacement.replace(
            world.organization,
            master_key=await ring.master_key_for_replacement(local=False),
        )
    assert await _data_keys(world) == []


async def test_a_process_that_knows_the_old_data_key_goes_on(world, run):
    """The data key of a running API is replaced under it."""
    owner = world.owner("project")
    await world.dao(kms=False).create(owner=owner, create_secret_dto=_provider_key())
    await run("replace")
    api = world.dao(kms=False)
    [found] = await api.list(owner=owner)
    assert (await run("replace"))[0] == 0
    await api.update(owner=owner, secret_id=found.id, update_secret_dto=HEADER_UPDATE)
    created = await api.create(owner=owner, create_secret_dto=_provider_key(NEW_VALUE))
    assert _value(await api.get_by_id(owner=owner, secret_id=created.id)) == NEW_VALUE
    assert {_value(s) for s in await api.list(owner=owner)} == {VALUE, NEW_VALUE}


async def test_the_former_crypt_key_only_opens(world, monkeypatch):
    """Only the command knows AGENTA_CRYPT_KEY_FORMER."""
    monkeypatch.setattr(env.agenta, "crypt_key", NEW_CRYPT_KEY)
    monkeypatch.setattr(env.agenta, "crypt_key_former", CRYPT_KEY)
    monkeypatch.setattr(data_keys, "_ring", None)
    assert data_keys.get_data_key_ring().crypt_keys == [NEW_CRYPT_KEY]

    former = DataKeyRing(crypt_key=CRYPT_KEY)
    wrapped, _ = await former.replacement_data_key(
        await former.master_key_for_replacement(local=False),
        organization_id=world.organization,
        master_key_names=[],
    )
    with pytest.raises(SecretDoesNotOpen):
        await DataKeyRing(crypt_key=NEW_CRYPT_KEY).unwrap(wrapped)
    both = DataKeyRing(crypt_key=NEW_CRYPT_KEY, former_crypt_key=CRYPT_KEY)
    await both.unwrap(wrapped)
    current = await both.master_key_for_replacement(local=False)
    assert current.name != wrapped.master_key_name


# What makes a server log parameters, and what the command sets instead.
LOGGING = {
    "log_parameter_max_length": ("-1", "0"),
    "log_parameter_max_length_on_error": ("-1", "0"),
    "debug_print_parse": ("on", "off"),
    "debug_print_rewritten": ("on", "off"),
    "debug_print_plan": ("on", "off"),
    "auto_explain.log_min_duration": ("0", "-1"),
    "pgaudit.log_parameter": ("on", "off"),
}


async def _set(connection, name, value):
    await connection.execute(
        text("SELECT set_config(:name, :value, true)"), {"name": name, "value": value}
    )


@pytest.mark.parametrize("name", LOGGING)
async def test_the_command_turns_the_log_of_parameters_off(world, name):
    logs, silent = LOGGING[name]
    async with world.engine.transaction() as connection:
        await _set(connection, name, logs)
        await _set(connection, "log_statement", "all")
        await replacement_module._log_no_parameters(connection)
        value = await connection.execute(
            text("SELECT current_setting(:name)"), {"name": name}
        )
        assert value.scalar_one() == silent


@pytest.mark.parametrize(
    "name", [name for name in LOGGING if name.endswith("on_error") or "debug" in name]
)
async def test_every_user_can_turn_these_logs_off(world, name):
    """So the check that refuses does not read them."""
    logs, silent = LOGGING[name]
    async with world.engine.transaction() as connection:
        await _set(connection, name, logs)
        await connection.execute(text("SET LOCAL ROLE pg_monitor"))
        await replacement_module._log_no_parameters(connection)
        value = await connection.execute(
            text("SELECT current_setting(:name)"), {"name": name}
        )
        assert value.scalar_one() == silent


@pytest.mark.parametrize(
    "name, value",
    [
        ("log_statement", "all"),
        ("log_statement", "mod"),
        ("log_min_duration_statement", "0"),
        ("log_min_duration_sample", "0"),
        ("log_transaction_sample_rate", "1"),
    ],
)
async def test_a_user_who_cannot_turn_the_log_off_is_refused(
    world, name, value, refusals
):
    async with world.engine.transaction() as connection:
        await _set(connection, name, value)
        await connection.execute(text("SET LOCAL ROLE pg_monitor"))
        with pytest.raises(DatabaseLogsParameters):
            await replacement_module._log_no_parameters(connection)
    [refusal] = refusals
    assert "can log the keys" in refusal["reason"]


@pytest.mark.parametrize(
    "name", ["auto_explain.log_min_duration", "pgaudit.log_parameter"]
)
async def test_an_extension_that_still_logs_is_refused(world, monkeypatch, name):
    monkeypatch.setattr(replacement_module, "_LOG_NO_PARAMETERS_SQL", "SELECT 1")
    async with world.engine.transaction() as connection:
        await _set(connection, name, LOGGING[name][0])
        with pytest.raises(DatabaseLogsParameters):
            await replacement_module._log_no_parameters(connection)


async def test_every_statement_with_a_key_follows_that_protection(
    world, run, monkeypatch
):
    protected = set()
    sent = []
    protect = replacement_module._log_no_parameters
    decrypt = replacement_module._decrypt

    async def then_protected(connection):
        await protect(connection)
        protected.add(id(connection.sync_connection.get_transaction()))

    def is_protected(connection):
        return id(connection.sync_connection.get_transaction()) in protected

    async def decrypts(connection, rows, *, key):
        if rows:
            sent.append(is_protected(connection))
        return await decrypt(connection, rows, key=key)

    monkeypatch.setattr(replacement_module, "_log_no_parameters", then_protected)
    monkeypatch.setattr(replacement_module, "_decrypt", decrypts)
    await _store_one_per_owner(world, world.former_dao())
    for operation in ("status", "replace"):
        sent.clear()
        assert (await run(operation))[0] == 0
        assert sent and all(sent)


async def test_a_server_that_logs_parameters_stops_the_command(world, run, monkeypatch):
    await _store_one_per_owner(world, world.former_dao())
    before = await world.rows()

    async def refuses(_connection):
        raise DatabaseLogsParameters()

    monkeypatch.setattr(replacement_module, "_log_no_parameters", refuses)
    for operation in ("status", "replace"):
        with pytest.raises(DatabaseLogsParameters):
            await run(operation)
    assert (await world.rows(), await _data_keys(world)) == (before, [])


def test_a_stopped_command_prints_a_message_and_no_driver_error(monkeypatch, capsys):
    driver_error = DBAPIError(
        "SELECT 1", {"key": CRYPT_KEY}, ConnectionError(CRYPT_KEY)
    )
    for error, message in (
        (MasterKeyMisconfigured("the settings do not fit"), "the settings do not fit"),
        (DatabaseLogsParameters(), str(DatabaseLogsParameters())),
        (
            driver_error,
            "the database gave an error or did not answer (ConnectionError)",
        ),
        (
            InvalidPasswordError(CRYPT_KEY),
            "the database gave an error or did not answer (InvalidPasswordError)",
        ),
        (OSError("host"), "the database gave an error or did not answer (OSError)"),
    ):

        async def stops(_args, error=error):
            raise error

        monkeypatch.setattr(command, "_main", stops)
        assert command.main(["status"]) == 1
        assert capsys.readouterr().err == f"Stopped: {message}\n"
