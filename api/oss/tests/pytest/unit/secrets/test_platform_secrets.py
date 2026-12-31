"""Unit tests for platform secret kinds (enum, redaction, DTOs, mappings, DAO, service)."""

import importlib.util
import inspect
import json
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
import sqlalchemy.exc
from pydantic import ValidationError
from sqlalchemy.dialects import postgresql

from oss.src.core.secrets.context import get_crypt_key
from oss.src.core.secrets.dtos import (
    CreateSecretDTO,
    PublicSecretResponseDTO,
    SecretDTO,
    SecretOwner,
    SecretResponseDTO,
    UpdateSecretDTO,
    UpdateSecretPayloadDTO,
)
from oss.src.core.secrets.enums import (
    ALWAYS_WRITE_ONLY_KINDS,
    PLATFORM_SECRET_KINDS,
    SecretKind,
    SecretOwnerKind,
    is_always_write_only,
    is_platform_kind,
)
from oss.src.core.secrets.redaction import (
    CREDENTIAL_FIELD_KINDS,
    DATA_CREDENTIAL_FIELDS,
    PRIMARY_CREDENTIAL_FIELDS,
    credential_material,
)
from oss.src.core.secrets.services import VaultService
from oss.src.core.secrets.types import SecretStorageError
from oss.src.dbs.postgres.secrets.dao import (
    _LOAD_EFFECTIVE_SQL,
    SecretsDAO,
    _owner_filter,
    _platform_filter,
)
from oss.src.dbs.postgres.secrets.mappings import (
    map_secrets_dbe_to_dto,
    map_secrets_dto_to_dbe,
    map_secrets_dto_to_dbe_update,
)


SENTINEL_KEY = "composio-platform-sentinel-key-9876543210"

_KNOWN_SECRETS_DAO_METHODS = frozenset(
    {
        "create",
        "get_by_id",
        "get_by_slug",
        "list",
        "update",
        "delete",
        "delete_by_owner",
        "list_by_ids",
        "list_sign_ins",
        "delete_sign_ins",
        "has_personal_sign_ins",
        "load_effective",
        # These two only open rows that another method read.
        "open_effective",
        "open_rows",
        "set_availability",
        "list_organization_project_ids",
        "get_platform_secret",
        "create_platform_secret_once",
    }
)


def test_composio_project_kind_membership_and_helpers():
    assert SecretKind.COMPOSIO_PROJECT.value == "composio_project"
    assert SecretKind.COMPOSIO_PROJECT in PLATFORM_SECRET_KINDS
    assert SecretKind.COMPOSIO_PROJECT in ALWAYS_WRITE_ONLY_KINDS

    for value in (
        SecretKind.COMPOSIO_PROJECT,
        "composio_project",
        "COMPOSIO_PROJECT",
    ):
        assert is_platform_kind(value) is True
        assert is_always_write_only(value) is True

    for non_platform in (
        SecretKind.PROVIDER_KEY,
        "provider_key",
        "PROVIDER_KEY",
        SecretKind.SSO_PROVIDER,
        "unknown_kind",
        None,
        123,
    ):
        assert is_platform_kind(non_platform) is False


def test_composio_project_redaction_map():
    assert DATA_CREDENTIAL_FIELDS["composio_project"] == ("api_key",)
    assert "composio_project" in CREDENTIAL_FIELD_KINDS
    assert "composio_project" not in PRIMARY_CREDENTIAL_FIELDS
    assert credential_material(
        "composio_project",
        {"project_id": "prj_123", "api_key": SENTINEL_KEY},
    ) == {"api_key": SENTINEL_KEY}


@pytest.mark.parametrize(
    "kind",
    [SecretKind.COMPOSIO_PROJECT, "composio_project", "COMPOSIO_PROJECT"],
)
def test_dtos_refuse_platform_kind_on_create_update_and_response(kind):
    payload = {"project_id": "prj_123", "api_key": SENTINEL_KEY}

    with pytest.raises(ValidationError) as excinfo:
        SecretDTO.model_validate({"kind": kind, "data": payload})
    assert SENTINEL_KEY not in str(excinfo.value)

    with pytest.raises(ValidationError) as excinfo:
        CreateSecretDTO.model_validate(
            {
                "header": {"name": "Composio"},
                "secret": {"kind": kind, "data": payload},
            }
        )
    assert SENTINEL_KEY not in str(excinfo.value)

    with pytest.raises(ValidationError) as excinfo:
        UpdateSecretPayloadDTO.model_validate({"kind": kind, "data": payload})
    assert SENTINEL_KEY not in str(excinfo.value)

    with pytest.raises(ValidationError) as excinfo:
        UpdateSecretDTO.model_validate({"secret": {"kind": kind, "data": payload}})
    assert SENTINEL_KEY not in str(excinfo.value)

    with pytest.raises(ValidationError) as excinfo:
        SecretResponseDTO.model_validate(
            {
                "id": uuid4(),
                "kind": kind,
                "data": payload,
                "header": {"name": "Composio"},
            }
        )
    assert SENTINEL_KEY not in str(excinfo.value)

    with pytest.raises(ValidationError) as excinfo:
        PublicSecretResponseDTO.model_validate(
            {
                "id": uuid4(),
                "kind": kind,
                "data": payload,
                "header": {"name": "Composio"},
                "value_status": {"configured": True},
            }
        )
    assert SENTINEL_KEY not in str(excinfo.value)


@pytest.mark.parametrize(
    "kind",
    [SecretKind.COMPOSIO_PROJECT, "composio_project", "COMPOSIO_PROJECT"],
)
def test_mappings_refuse_platform_kind_without_value_in_message(kind):
    row = SimpleNamespace(
        id=uuid4(),
        slug=None,
        kind=kind,
        data=json.dumps({"project_id": "prj_123", "api_key": SENTINEL_KEY}),
        project_id=None,
        organization_id=uuid4(),
        user_id=None,
        name=None,
        description=None,
        created_at=None,
        updated_at=None,
        availability="all_projects",
    )
    with pytest.raises(ValueError) as excinfo:
        map_secrets_dbe_to_dto(secrets_dbe=row)
    assert SENTINEL_KEY not in str(excinfo.value)

    fake_create_dto = SimpleNamespace(
        slug=None,
        header=None,
        write_only=True,
        secret=SimpleNamespace(
            kind=kind,
            data=SimpleNamespace(
                model_dump=lambda **_: {
                    "project_id": "prj_123",
                    "api_key": SENTINEL_KEY,
                }
            ),
        ),
    )
    with pytest.raises(ValueError) as excinfo:
        map_secrets_dto_to_dbe(
            project_id=None,
            organization_id=uuid4(),
            secret_dto=fake_create_dto,
        )
    assert SENTINEL_KEY not in str(excinfo.value)

    with pytest.raises(ValueError) as excinfo:
        map_secrets_dto_to_dbe_update(
            secrets_dbe=row,
            update_secret_dto=UpdateSecretDTO(),
        )
    assert SENTINEL_KEY not in str(excinfo.value)


def test_owner_filter_and_load_effective_exclude_platform_kinds():
    """The kind is compared as text: Postgres refuses a query that names an enum label it
    does not have, and the Helm chart starts new pods before it runs the migrations."""
    owners = [
        (SecretOwner(kind=SecretOwnerKind.PROJECT, id=uuid4()), False),
        (
            SecretOwner.for_user(organization_id=uuid4(), user_id=uuid4()),
            False,
        ),
        (SecretOwner(kind=SecretOwnerKind.ORGANIZATION, id=uuid4()), False),
        (SecretOwner(kind=SecretOwnerKind.ORGANIZATION, id=uuid4()), True),
    ]
    dialect = postgresql.dialect()
    for owner, shareable in owners:
        compiled = [
            str(expr.compile(dialect=dialect))
            for expr in _owner_filter(owner, shareable=shareable)
        ]
        assert any(
            "secrets.kind IS NULL" in sql and "CAST(secrets.kind AS TEXT) NOT IN" in sql
            for sql in compiled
        ), (
            f"missing platform kind exclusion for {owner} shareable={shareable}: {compiled}"
        )

    assert "s.kind::text NOT IN ('COMPOSIO_PROJECT')" in _LOAD_EFFECTIVE_SQL

    platform = _platform_filter(
        organization_id=uuid4(), kind=SecretKind.COMPOSIO_PROJECT
    )
    assert "CAST(secrets.kind AS TEXT) =" in str(platform[-1].compile(dialect=dialect))


@pytest.mark.parametrize(
    "bad_kind",
    [
        SecretKind.PROVIDER_KEY,
        SecretKind.SSO_PROVIDER,
        SecretKind.CUSTOM_SECRET,
        "composio_project",
    ],
)
async def test_dao_platform_methods_refuse_non_platform_kinds(bad_kind):
    dao = SecretsDAO(engine=SimpleNamespace())
    org_id = uuid4()

    with pytest.raises(ValueError):
        await dao.get_platform_secret(organization_id=org_id, kind=bad_kind)

    called = False

    async def _create():
        nonlocal called
        called = True
        return {"project_id": "prj_1", "api_key": SENTINEL_KEY}

    with pytest.raises(ValueError):
        await dao.create_platform_secret_once(
            organization_id=org_id,
            kind=bad_kind,
            create=_create,
        )
    assert called is False


async def test_vault_service_platform_methods_set_encryption_key_and_delegate():
    seen_keys = []
    expected = {"project_id": "prj_123", "api_key": SENTINEL_KEY}

    async def _fake_get(*, organization_id, kind):
        seen_keys.append(("get", organization_id, kind, get_crypt_key()))
        return expected

    async def _fake_create_once(*, organization_id, kind, create):
        seen_keys.append(("create", organization_id, kind, get_crypt_key()))
        return await create()

    dao = SimpleNamespace(
        get_platform_secret=AsyncMock(side_effect=_fake_get),
        create_platform_secret_once=AsyncMock(side_effect=_fake_create_once),
    )
    service = VaultService(secrets_dao=dao)
    org_id = uuid4()

    got = await service.get_platform_secret(
        organization_id=org_id, kind=SecretKind.COMPOSIO_PROJECT
    )
    assert got == expected

    created = await service.create_platform_secret_once(
        organization_id=org_id,
        kind=SecretKind.COMPOSIO_PROJECT,
        create=AsyncMock(return_value=expected),
    )
    assert created == expected
    assert seen_keys == [
        ("get", org_id, SecretKind.COMPOSIO_PROJECT, service._crypt_key),
        ("create", org_id, SecretKind.COMPOSIO_PROJECT, service._crypt_key),
    ]


def test_every_secrets_dao_public_method_is_accounted_for():
    actual = {
        name
        for name, _ in inspect.getmembers(SecretsDAO, predicate=inspect.isfunction)
        if not name.startswith("_")
    }
    unknown = actual - _KNOWN_SECRETS_DAO_METHODS
    assert not unknown, (
        "New SecretsDAO public method(s) must exclude platform secret kinds and be "
        "covered in integration/secrets/test_platform_secrets_postgres.py before "
        f"adding them to _KNOWN_SECRETS_DAO_METHODS: {sorted(unknown)}"
    )
    stale = _KNOWN_SECRETS_DAO_METHODS - actual
    assert not stale, (
        "Remove deleted SecretsDAO method(s) from _KNOWN_SECRETS_DAO_METHODS: "
        f"{sorted(stale)}"
    )


def test_migration_oss000000078_downgrade_refuses_when_rows_exist(monkeypatch):
    migration_path = (
        Path(__file__).resolve().parents[4]
        / "databases"
        / "postgres"
        / "migrations"
        / "core_oss"
        / "versions"
        / "oss000000078_add_composio_project_secret_kind.py"
    )
    spec = importlib.util.spec_from_file_location("_oss000000078", migration_path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)

    assert module.revision == "oss000000078"
    assert module.down_revision == "oss000000077"

    class _Result:
        def __init__(self, row):
            self._row = row

        def first(self):
            return self._row

    class _Bind:
        def __init__(self, row):
            self._row = row

        def execute(self, _stmt):
            return _Result(self._row)

    monkeypatch.setattr(module.op, "get_bind", lambda: _Bind((1,)))
    with pytest.raises(RuntimeError):
        module.downgrade()

    monkeypatch.setattr(module.op, "get_bind", lambda: _Bind(None))
    module.downgrade()


def test_only_known_modules_name_the_secrets_table():
    """A new module that reads `secrets` must leave platform kinds out. Add it here
    together with a case in `test_platform_secrets_postgres.py`."""
    import re
    from pathlib import Path

    import oss

    api = Path(oss.__file__).resolve().parents[1]
    names_table = re.compile(r"SecretsDBE|\b(?:FROM|JOIN|INTO|UPDATE)\s+secrets\b")
    found = {
        str(path.relative_to(api))
        for root in ("oss/src", "ee/src", "entrypoints")
        for path in (api / root).rglob("*.py")
        if names_table.search(path.read_text(encoding="utf-8"))
    }
    assert found == {
        "oss/src/dbs/postgres/account_choices/dao.py",
        "oss/src/dbs/postgres/gateways/tenancy.py",
        "oss/src/dbs/postgres/secrets/dao.py",
        # The command that replaces data keys moves the rows of every kind, and says so in
        # `test_platform_secret_data_keys.py`.
        "oss/src/dbs/postgres/secrets/data_key_replacement.py",
        # Asks only if there are rows.
        "oss/src/dbs/postgres/secrets/data_keys.py",
        "oss/src/dbs/postgres/secrets/dbes.py",
        "oss/src/dbs/postgres/secrets/filters.py",
        "oss/src/dbs/postgres/secrets/mappings.py",
        "oss/src/dbs/postgres/webhooks/dao.py",
    }


@pytest.mark.parametrize(
    "error", [OSError("no route"), sqlalchemy.exc.TimeoutError("pool is full")]
)
async def test_an_unreachable_store_is_a_storage_error(error):
    class _Engine:
        def session(self):
            raise error

    dao = SecretsDAO(engine=_Engine())
    arguments = {"organization_id": uuid4(), "kind": SecretKind.COMPOSIO_PROJECT}
    with pytest.raises(SecretStorageError):
        await dao.get_platform_secret(**arguments)
    with pytest.raises(SecretStorageError):
        await dao.create_platform_secret_once(**arguments, create=None)
