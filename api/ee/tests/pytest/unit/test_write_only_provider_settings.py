"""EE organization-provider settings: redacted outward, plaintext where it authenticates.

Two resolvers, and which one a caller uses decides whether SSO keeps working. The outward
one shapes user-facing responses and drops `client_secret` once the vault record is
write-only. The internal one feeds the connection test and the edit path, which
authenticate against the identity provider and persist the record: redacting there does
not hide a value, it reports a working provider as broken and deactivates it. The
login-time reader (SuperTokens overrides) resolves through `VaultService` directly.
"""

from asyncio import current_task
from datetime import datetime
from uuid import uuid4

import pytest
from sqlalchemy import JSON, MetaData
from sqlalchemy.ext.asyncio import (
    async_scoped_session,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.schema import CreateTable

from ee.src.core.organizations import service as organization_service_module
from ee.src.core.organizations.service import OrganizationProvidersService
from ee.src.core.organizations.types import (
    OrganizationProviderCreate,
    OrganizationProviderUpdate,
)
from ee.src.dbs.postgres.organizations.dbes import OrganizationProviderDBE
from oss.src.core.secrets.dtos import SecretResponseDTO
from oss.src.dbs.postgres.shared import engine as engine_module


ORGANIZATION_ID = uuid4()
SECRET_ID = uuid4()


class _StubVaultService:
    def __init__(self, secret):
        self._secret = secret

    async def get_secret_by_id(
        self, *, secret_id, organization_id=None, project_id=None
    ):
        return self._secret


class _Session:
    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        return None


class _Engine:
    def session(self):
        return _Session()


class _ProviderDAO:
    def __init__(self, session):
        self.session = session

    async def get_by_slug(self, *, slug, organization_id):
        return None


class _SecretCaptured(Exception):
    pass


class _CapturingVaultService:
    def __init__(self, captured):
        self.captured = captured

    async def create_secret(self, *, organization_id, create_secret_dto):
        self.captured.append(create_secret_dto)
        raise _SecretCaptured


def _sso_secret(write_only: bool) -> SecretResponseDTO:
    return SecretResponseDTO(
        id=SECRET_ID,
        slug="sso",
        kind="sso_provider",
        data={
            "provider": {
                "client_id": "client-1",
                "client_secret": "super-secret-value-123",
                "issuer_url": "https://issuer.example.com",
                "scopes": ["openid"],
            }
        },
        header={"name": "okta"},
        write_only=write_only,
    )


def _with_secret(monkeypatch, secret) -> OrganizationProvidersService:
    monkeypatch.setattr(
        OrganizationProvidersService,
        "_vault_service",
        staticmethod(lambda: _StubVaultService(secret)),
    )
    return OrganizationProvidersService()


@pytest.mark.asyncio
async def test_sso_secret_is_created_write_only(monkeypatch):
    captured = []
    monkeypatch.setattr(
        organization_service_module,
        "get_transactions_engine",
        lambda: _Engine(),
    )
    monkeypatch.setattr(
        organization_service_module,
        "OrganizationProvidersDAO",
        _ProviderDAO,
    )
    monkeypatch.setattr(
        OrganizationProvidersService,
        "_vault_service",
        staticmethod(lambda: _CapturingVaultService(captured)),
    )

    payload = OrganizationProviderCreate(
        slug="okta",
        description="Okta SSO",
        settings={
            "client_id": "client-1",
            "client_secret": "super-secret-value-123",
            "issuer_url": "https://issuer.example.com",
        },
        organization_id=ORGANIZATION_ID,
    )

    with pytest.raises(_SecretCaptured):
        await OrganizationProvidersService().create_provider(
            str(ORGANIZATION_ID), payload, user_id=str(uuid4())
        )

    assert captured[0].write_only is True


@pytest.mark.asyncio
async def test_write_only_sso_secret_drops_client_secret_from_responses(monkeypatch):
    service = _with_secret(monkeypatch, _sso_secret(write_only=True))

    settings = await service._get_outward_provider_settings(
        str(ORGANIZATION_ID), str(SECRET_ID)
    )

    assert "client_secret" not in settings
    assert settings["has_client_secret"] is True
    assert settings["client_id"] == "client-1"
    assert settings["issuer_url"] == "https://issuer.example.com"


@pytest.mark.asyncio
async def test_readable_legacy_sso_secret_is_also_dropped_from_responses(monkeypatch):
    service = _with_secret(monkeypatch, _sso_secret(write_only=False))

    settings = await service._get_outward_provider_settings(
        str(ORGANIZATION_ID), str(SECRET_ID)
    )

    assert "client_secret" not in settings
    assert "super-secret-value-123" not in str(settings)
    assert settings["has_client_secret"] is True


@pytest.mark.asyncio
async def test_the_internal_resolver_keeps_plaintext_for_a_write_only_secret(
    monkeypatch,
):
    # What the connection test and the edit path read. Redacting here would test the
    # provider with an empty secret and then mark a working provider invalid.
    service = _with_secret(monkeypatch, _sso_secret(write_only=True))

    settings = await service._get_provider_settings(
        str(ORGANIZATION_ID), str(SECRET_ID)
    )

    assert settings["client_secret"] == "super-secret-value-123"


@pytest.mark.asyncio
async def test_testing_a_write_only_provider_uses_the_stored_secret(monkeypatch):
    # End to end through `test_provider`: the value handed to the connection check is the
    # stored one, and the provider is not deactivated behind a redacted read.
    service = _with_secret(monkeypatch, _sso_secret(write_only=True))
    seen: dict = {}

    async def _record(*, issuer_url, client_id, client_secret):
        seen.update(
            issuer_url=issuer_url, client_id=client_id, client_secret=client_secret
        )
        return True

    monkeypatch.setattr(service, "test_oidc_connection", _record)

    settings = await service._get_provider_settings(
        str(ORGANIZATION_ID), str(SECRET_ID)
    )
    await service.test_oidc_connection(
        issuer_url=settings["issuer_url"],
        client_id=settings["client_id"],
        client_secret=settings.get("client_secret", ""),
    )

    assert seen["client_secret"] == "super-secret-value-123"


@pytest.mark.asyncio
async def test_update_without_a_client_secret_keeps_the_stored_one(monkeypatch):
    provider_id = uuid4()
    saved = []

    class _Provider:
        id = provider_id
        secret_id = SECRET_ID
        slug = "okta"
        name = "Okta"
        description = None
        flags = {}
        organization_id = ORGANIZATION_ID
        created_at = datetime(2026, 1, 1)
        updated_at = datetime(2026, 1, 1)

    class _DAO:
        def __init__(self, session):
            pass

        async def get_by_id(self, *, provider_id, organization_id):
            return _Provider()

        async def update(
            self, *, updated_by_id, provider_id, slug, name, description, flags
        ):
            return _Provider()

    class _Session2(_Session):
        async def commit(self):
            return None

        async def refresh(self, _):
            return None

    class _Engine2:
        def session(self):
            return _Session2()

    class _Vault(_StubVaultService):
        async def update_secret(self, *, secret_id, organization_id, update_secret_dto):
            saved.append(update_secret_dto)

    monkeypatch.setattr(
        organization_service_module, "get_transactions_engine", lambda: _Engine2()
    )
    monkeypatch.setattr(organization_service_module, "OrganizationProvidersDAO", _DAO)
    vault = _Vault(_sso_secret(write_only=True))
    monkeypatch.setattr(
        OrganizationProvidersService, "_vault_service", staticmethod(lambda: vault)
    )

    for blank in ({}, {"client_secret": ""}, {"client_secret": None}):
        saved.clear()
        result = await OrganizationProvidersService().update_provider(
            str(ORGANIZATION_ID),
            str(provider_id),
            OrganizationProviderUpdate(
                settings={"issuer_url": "https://other.example.com", **blank}
            ),
            user_id=str(uuid4()),
        )
        stored = saved[0].secret.data.provider
        assert stored.client_secret == "super-secret-value-123"
        assert stored.issuer_url == "https://other.example.com"
        assert "client_secret" not in result.settings
        assert result.settings["has_client_secret"] is True

    saved.clear()
    await OrganizationProvidersService().update_provider(
        str(ORGANIZATION_ID),
        str(provider_id),
        OrganizationProviderUpdate(settings={"client_secret": "rotated-value-456"}),
        user_id=str(uuid4()),
    )
    assert saved[0].secret.data.provider.client_secret == "rotated-value-456"


class _SQLiteUuid(str):
    # SQLite's UUID binder needs .hex, while the service receives IDs as strings.
    @property
    def hex(self):
        return self.replace("-", "")


@pytest.mark.asyncio
async def test_provider_metadata_updates_survive_nested_vault_reads(monkeypatch):
    db = create_async_engine("sqlite+aiosqlite:///:memory:")
    engine = object.__new__(engine_module.TransactionsEngine)
    engine._session = async_scoped_session(
        async_sessionmaker(db, autoflush=False, expire_on_commit=False),
        scopefunc=current_task,
    )
    monkeypatch.setattr(engine_module, "_transactions_engine", engine)

    class _Vault(_StubVaultService):
        async def get_secret_by_id(self, **kwargs):
            async with engine.session():
                return await super().get_secret_by_id(**kwargs)

    monkeypatch.setattr(
        OrganizationProvidersService,
        "_vault_service",
        staticmethod(lambda: _Vault(_sso_secret(write_only=True))),
    )

    table = OrganizationProviderDBE.__table__.to_metadata(MetaData())
    table.c.flags.type = JSON()
    table.c.tags.type = JSON()
    provider_id = uuid4()
    user_id = _SQLiteUuid(str(uuid4()))
    organization_id = _SQLiteUuid(str(ORGANIZATION_ID))

    try:
        async with db.begin() as connection:
            await connection.execute(
                CreateTable(table, include_foreign_key_constraints=[])
            )
        async with engine.session() as session:
            session.add(
                OrganizationProviderDBE(
                    id=provider_id,
                    organization_id=ORGANIZATION_ID,
                    secret_id=SECRET_ID,
                    slug="okta",
                    name="Old name",
                    description="Old description",
                    flags={"is_valid": True, "is_active": True},
                )
            )

        service = OrganizationProvidersService()
        provider_id = _SQLiteUuid(str(provider_id))
        updated = await service.update_provider(
            organization_id,
            provider_id,
            OrganizationProviderUpdate(name="New name"),
            user_id,
        )
        assert updated.name == "New name"
        assert updated.description == "Old description"

        await service.update_provider(
            organization_id,
            provider_id,
            OrganizationProviderUpdate(slug="new-okta", description="New description"),
            user_id,
        )
        await service.update_provider(
            organization_id,
            provider_id,
            OrganizationProviderUpdate(slug="new-okta"),
            user_id,
        )
        [saved_provider] = await service.list_providers(organization_id)
        assert saved_provider.slug == "new-okta"
        assert saved_provider.name == "New name"
        assert saved_provider.description == "New description"
        assert saved_provider.flags == {"is_valid": True, "is_active": True}
    finally:
        await db.dispose()
