"""Regression tests for SEC-2026-014: LLM provider keys are always write-only.

Drives the real `VaultRouter`, `VaultService`, `SecretsDBE` mappings, `redaction`, and
default role permission catalog (`DefaultRole` -> `Permission.default_permissions`) over
an in-memory `SecretsDBE` store that holds real encrypted-JSON-shaped payloads.

Verifies:
- `DefaultRole.VIEWER` retains `VIEW_SECRET` (connected providers and masked previews stay).
- Per role (Viewer, Editor, Owner):
  - Reading a legacy unmarked `provider_key` or `custom_provider` row returns no plaintext
    and marks `write_only=True` with a masked preview.
  - Creating a `provider_key` or `custom_provider` with `write_only=False` results in
    `write_only=True` (for Editor/Owner; Viewer gets 403).
  - Updating a legacy unmarked row (secret update or header-only rename) persists
    `write_only=True` in storage and returns no plaintext (for Editor/Owner; Viewer gets 403).
- The runtime `secret-resolve` path still receives the raw plaintext key and credential
  extras for legacy unmarked rows (before and after updates).
- Pre-deploy cached DTOs with `write_only=False` still fail closed on rehydration.
"""

import json
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from oss.src.apis.fastapi.vault import router as vault_router_module
from oss.src.apis.fastapi.vault.router import VaultRouter
from oss.src.core.access.permissions.types import DefaultRole, Permission
from oss.src.core.secrets.claude_token import ClaudeTokenClient
from oss.src.core.secrets.dtos import (
    CachedEffectiveSecrets,
    CreateSecretDTO,
    SecretResponseDTO,
    UpdateSecretDTO,
)
from oss.src.core.secrets.enums import (
    ALWAYS_WRITE_ONLY_KINDS,
    SecretKind,
    is_always_write_only,
)
from oss.src.core.secrets.redaction import project_secret_response
from oss.src.core.secrets.services import VaultService
from oss.src.core.secrets.subscription_login import SubscriptionLoginRunnerClient
from oss.src.core.secrets.subscription_service import SubscriptionLoginService
from oss.src.dbs.postgres.secrets.dbes import SecretsDBE
from oss.src.dbs.postgres.secrets.mappings import (
    map_secrets_dbe_to_dto,
    map_secrets_dto_to_dbe,
    map_secrets_dto_to_dbe_update,
)
from oss.src.middlewares.auth import SECRET_RESOLVE_GRANT
from oss.tests.pytest.utils.organization_secrets import (
    load_effective_from_list,
    open_plain_effective,
    owner_scope,
)

PROJECT_ID = uuid4()
USER_ID = uuid4()

LEGACY_STANDARD_KEY = "sk-legacy-standard-openai-secret-9Qa"
LEGACY_CUSTOM_KEY = "sk-legacy-custom-provider-secret-7Zb"
LEGACY_CUSTOM_EXTRA = "aws-legacy-secret-access-key-value"
NEW_STANDARD_KEY = "sk-new-standard-openai-secret-1Xy"
NEW_CUSTOM_KEY = "sk-new-custom-provider-secret-2Wv"

GRANT_HEADERS = {"x-test-grant": "1"}


class _InMemoryDBESecretsDAO:
    """In-memory DAO backed by real `SecretsDBE` objects and real postgres mappings."""

    load_effective = load_effective_from_list
    open_effective = open_plain_effective

    def __init__(self):
        self.rows: dict[UUID, SecretsDBE] = {}

    def seed_legacy_row(self, dbe: SecretsDBE) -> SecretsDBE:
        """Insert a raw pre-v0.114.0 row without running `CreateSecretDTO`."""
        self.rows[dbe.id] = dbe
        return dbe

    async def create(self, *, owner, create_secret_dto, management=None, **_kwargs):
        project_id, organization_id = owner_scope(owner)
        dbe = map_secrets_dto_to_dbe(
            project_id=project_id,
            organization_id=organization_id,
            secret_dto=create_secret_dto,
            management=management,
        )
        dbe.id = uuid4()
        self.rows[dbe.id] = dbe
        return map_secrets_dbe_to_dto(secrets_dbe=dbe)

    async def list(self, *, owner, **_kwargs):
        owner_scope(owner)
        return [map_secrets_dbe_to_dto(secrets_dbe=dbe) for dbe in self.rows.values()]

    async def get_by_id(self, *, owner, secret_id, **_kwargs):
        owner_scope(owner)
        dbe = self.rows.get(secret_id)
        return map_secrets_dbe_to_dto(secrets_dbe=dbe) if dbe is not None else None

    async def get_by_slug(self, *, owner, secret_slug, **_kwargs):
        owner_scope(owner)
        dbe = next((r for r in self.rows.values() if r.slug == secret_slug), None)
        return map_secrets_dbe_to_dto(secrets_dbe=dbe) if dbe is not None else None

    async def update(
        self,
        *,
        owner,
        secret_id,
        update_secret_dto,
        user_id=None,
        resolve_update=None,
        **_kwargs,
    ):
        owner_scope(owner)
        dbe = self.rows.get(secret_id)
        if dbe is None:
            return None
        if resolve_update is not None:
            stored_dto = map_secrets_dbe_to_dto(secrets_dbe=dbe)
            update_secret_dto = resolve_update(stored_dto, update_secret_dto)
        map_secrets_dto_to_dbe_update(
            secrets_dbe=dbe,
            update_secret_dto=update_secret_dto,
            user_id=user_id,
        )
        return map_secrets_dbe_to_dto(secrets_dbe=dbe)

    async def delete(self, *, owner, secret_id, authorize_delete=None, **_kwargs):
        owner_scope(owner)
        dbe = self.rows.get(secret_id)
        if dbe is not None and authorize_delete is not None:
            authorize_delete(map_secrets_dbe_to_dto(secrets_dbe=dbe))
        self.rows.pop(secret_id, None)


def _legacy_standard_dbe() -> SecretsDBE:
    """Pre-v0.114.0 standard provider key row: no `write_only` key in encrypted JSON."""
    return SecretsDBE(
        id=uuid4(),
        slug="legacy-openai",
        name="Legacy OpenAI",
        description="Saved before v0.114.0",
        project_id=PROJECT_ID,
        kind=SecretKind.PROVIDER_KEY,
        data=json.dumps(
            {
                "kind": "openai",
                "provider": {"key": LEGACY_STANDARD_KEY},
            }
        ),
    )


def _legacy_custom_dbe() -> SecretsDBE:
    """Pre-v0.114.0 custom provider row: no `write_only` key in encrypted JSON."""
    return SecretsDBE(
        id=uuid4(),
        slug="legacy-bedrock",
        name="Legacy Bedrock",
        description="Saved before v0.114.0",
        project_id=PROJECT_ID,
        kind=SecretKind.CUSTOM_PROVIDER,
        data=json.dumps(
            {
                "kind": "bedrock",
                "provider_slug": "Legacy Bedrock",
                "provider": {
                    "key": LEGACY_CUSTOM_KEY,
                    "url": "https://bedrock.example.com",
                    "extras": {
                        "aws_region_name": "us-east-1",
                        "aws_secret_access_key": LEGACY_CUSTOM_EXTRA,
                    },
                },
                "models": [{"slug": "claude-3-5-sonnet"}],
            }
        ),
    )


def _vault_router(vault_service: VaultService) -> VaultRouter:
    return VaultRouter(
        vault_service=vault_service,
        subscription_login_service=SubscriptionLoginService(
            vault_service=vault_service,
            runner_client=SubscriptionLoginRunnerClient(base_url="", token=""),
            claude_token_client=ClaudeTokenClient(),
        ),
    )


def _build_client(monkeypatch, dao: _InMemoryDBESecretsDAO):
    """Build a VaultRouter TestClient enforcing `Permission.default_permissions` per role."""
    active_role = {"role": DefaultRole.OWNER}

    async def _check_action_access(*, permission, **_kwargs):
        return permission in Permission.default_permissions(active_role["role"])

    monkeypatch.setattr(
        vault_router_module, "check_action_access", _check_action_access
    )

    app = FastAPI()

    @app.middleware("http")
    async def _principal(request, call_next):
        request.state.user_id = str(USER_ID)
        request.state.project_id = str(PROJECT_ID)
        role_header = request.headers.get("x-test-role")
        if role_header:
            active_role["role"] = DefaultRole(role_header)
        if request.headers.get("x-test-grant"):
            request.state.token_grants = (SECRET_RESOLVE_GRANT,)
        return await call_next(request)

    app.include_router(_vault_router(VaultService(dao)).router)
    return TestClient(app)


def _role_headers(role: DefaultRole) -> dict[str, str]:
    return {"x-test-role": role.value}


# --- enum / helper contract ------------------------------------------------------------


def test_provider_key_kinds_are_always_write_only():
    assert SecretKind.PROVIDER_KEY in ALWAYS_WRITE_ONLY_KINDS
    assert SecretKind.CUSTOM_PROVIDER in ALWAYS_WRITE_ONLY_KINDS
    assert is_always_write_only(SecretKind.PROVIDER_KEY) is True
    assert is_always_write_only(SecretKind.CUSTOM_PROVIDER) is True
    assert is_always_write_only("provider_key") is True
    assert is_always_write_only("custom_provider") is True
    # Raw SQL queries return Postgres enum member names (uppercase).
    assert is_always_write_only("PROVIDER_KEY") is True
    assert is_always_write_only("CUSTOM_PROVIDER") is True
    # Custom secrets remain creator's choice.
    assert is_always_write_only(SecretKind.CUSTOM_SECRET) is False


def test_viewer_role_keeps_view_secret_permission():
    viewer_perms = Permission.default_permissions(DefaultRole.VIEWER)
    assert Permission.VIEW_SECRET in viewer_perms
    assert Permission.EDIT_SECRET not in viewer_perms


# --- per-role reads on legacy unmarked rows --------------------------------------------


@pytest.mark.parametrize(
    "role",
    [DefaultRole.VIEWER, DefaultRole.EDITOR, DefaultRole.OWNER],
)
def test_legacy_unmarked_provider_rows_return_no_plaintext_for_any_role(
    monkeypatch, role
):
    dao = _InMemoryDBESecretsDAO()
    standard = dao.seed_legacy_row(_legacy_standard_dbe())
    custom = dao.seed_legacy_row(_legacy_custom_dbe())
    # Confirm the seeded rows genuinely carry no write_only mark in storage.
    assert "write_only" not in json.loads(standard.data)
    assert "write_only" not in json.loads(custom.data)

    client = _build_client(monkeypatch, dao)
    headers = _role_headers(role)

    # 1. List endpoint
    listed = client.get("/secrets/", headers=headers)
    assert listed.status_code == 200, listed.text
    assert LEGACY_STANDARD_KEY not in listed.text
    assert LEGACY_CUSTOM_KEY not in listed.text
    assert LEGACY_CUSTOM_EXTRA not in listed.text

    by_id = {row["id"]: row for row in listed.json()}
    std_row = by_id[str(standard.id)]
    assert std_row["write_only"] is True
    assert "key" not in std_row["data"]["provider"]
    assert std_row["value_status"]["configured"] is True
    assert std_row["value_status"]["preview"] == "sk-****9Qa"

    cust_row = by_id[str(custom.id)]
    assert cust_row["write_only"] is True
    assert "key" not in cust_row["data"]["provider"]
    assert "aws_secret_access_key" not in cust_row["data"]["provider"].get("extras", {})
    assert cust_row["data"]["provider"]["extras"]["aws_region_name"] == "us-east-1"
    assert cust_row["value_status"]["configured"] is True
    assert cust_row["value_status"]["preview"] == "sk-****7Zb"

    # 2. Read by id and by slug
    for ref in (str(standard.id), standard.slug):
        resp = client.get(f"/secrets/{ref}", headers=headers)
        assert resp.status_code == 200, resp.text
        assert LEGACY_STANDARD_KEY not in resp.text
        body = resp.json()
        assert body["write_only"] is True
        assert "key" not in body["data"]["provider"]
        assert body["value_status"]["preview"] == "sk-****9Qa"

    for ref in (str(custom.id), custom.slug):
        resp = client.get(f"/secrets/{ref}", headers=headers)
        assert resp.status_code == 200, resp.text
        assert LEGACY_CUSTOM_KEY not in resp.text
        assert LEGACY_CUSTOM_EXTRA not in resp.text
        body = resp.json()
        assert body["write_only"] is True
        assert "key" not in body["data"]["provider"]
        assert "aws_secret_access_key" not in body["data"]["provider"].get("extras", {})


# --- per-role create with write_only: false --------------------------------------------


@pytest.mark.parametrize(
    "role",
    [DefaultRole.VIEWER, DefaultRole.EDITOR, DefaultRole.OWNER],
)
@pytest.mark.parametrize("kind", ["provider_key", "custom_provider"])
def test_create_provider_key_with_write_only_false_is_forced_write_only(
    monkeypatch, role, kind
):
    dao = _InMemoryDBESecretsDAO()
    client = _build_client(monkeypatch, dao)

    if kind == "provider_key":
        secret_value = NEW_STANDARD_KEY
        payload = {
            "header": {"name": "OpenAI Direct"},
            "write_only": False,
            "secret": {
                "kind": "provider_key",
                "data": {"kind": "openai", "provider": {"key": secret_value}},
            },
        }
    else:
        secret_value = NEW_CUSTOM_KEY
        payload = {
            "header": {"name": "Custom Direct"},
            "write_only": False,
            "secret": {
                "kind": "custom_provider",
                "data": {
                    "kind": "custom",
                    "provider": {
                        "url": "https://gateway.example.com/v1",
                        "key": secret_value,
                    },
                    "models": [{"slug": "my-model"}],
                },
            },
        }

    response = client.post("/secrets/", json=payload, headers=_role_headers(role))

    if role == DefaultRole.VIEWER:
        assert response.status_code == 403
        assert len(dao.rows) == 0
        return

    assert response.status_code == 200, response.text
    assert secret_value not in response.text
    body = response.json()
    assert body["write_only"] is True
    assert "key" not in body["data"]["provider"]
    assert body["value_status"]["configured"] is True
    assert body["value_status"]["preview"] is not None

    # The persisted DB row also carries write_only=True.
    stored_dbe = dao.rows[UUID(body["id"])]
    assert json.loads(stored_dbe.data).get("write_only") is True


# --- per-role update on legacy unmarked rows -------------------------------------------


@pytest.mark.parametrize(
    "role",
    [DefaultRole.VIEWER, DefaultRole.EDITOR, DefaultRole.OWNER],
)
@pytest.mark.parametrize("kind", ["provider_key", "custom_provider"])
def test_updating_a_legacy_unmarked_provider_row_makes_it_write_only(
    monkeypatch, role, kind
):
    dao = _InMemoryDBESecretsDAO()
    seeded = dao.seed_legacy_row(
        _legacy_standard_dbe() if kind == "provider_key" else _legacy_custom_dbe()
    )
    assert "write_only" not in json.loads(seeded.data)

    client = _build_client(monkeypatch, dao)

    if kind == "provider_key":
        update_body = {
            "header": {"name": "OpenAI Renamed"},
            "secret": {
                "kind": "provider_key",
                "data": {"kind": "openai", "provider": {}},
            },
        }
        expected_plaintext = LEGACY_STANDARD_KEY
    else:
        update_body = {
            "header": {"name": "Bedrock Renamed"},
            "secret": {
                "kind": "custom_provider",
                "data": {
                    "kind": "bedrock",
                    "provider": {
                        # The saved URL and region: a new one needs a new key.
                        "url": "https://bedrock.example.com",
                        "extras": {"aws_region_name": "us-east-1"},
                    },
                    "models": [{"slug": "claude-3-5-sonnet"}],
                },
            },
        }
        expected_plaintext = LEGACY_CUSTOM_KEY

    response = client.put(
        f"/secrets/{seeded.id}", json=update_body, headers=_role_headers(role)
    )

    if role == DefaultRole.VIEWER:
        assert response.status_code == 403
        return

    assert response.status_code == 200, response.text
    assert expected_plaintext not in response.text
    assert LEGACY_CUSTOM_EXTRA not in response.text
    body = response.json()
    assert body["write_only"] is True
    assert "key" not in body["data"]["provider"]

    # Storage now has the explicit write_only mark AND kept the omitted credential.
    persisted = json.loads(dao.rows[seeded.id].data)
    assert persisted.get("write_only") is True
    assert persisted["provider"]["key"] == expected_plaintext
    if kind == "custom_provider":
        assert (
            persisted["provider"]["extras"]["aws_secret_access_key"]
            == LEGACY_CUSTOM_EXTRA
        )


@pytest.mark.parametrize(
    "role",
    [DefaultRole.VIEWER, DefaultRole.EDITOR, DefaultRole.OWNER],
)
def test_header_only_update_on_legacy_row_persists_write_only(monkeypatch, role):
    dao = _InMemoryDBESecretsDAO()
    seeded = dao.seed_legacy_row(_legacy_standard_dbe())
    assert "write_only" not in json.loads(seeded.data)

    client = _build_client(monkeypatch, dao)
    response = client.put(
        f"/secrets/{seeded.id}",
        json={"header": {"name": "OpenAI Header Rename"}},
        headers=_role_headers(role),
    )

    if role == DefaultRole.VIEWER:
        assert response.status_code == 403
        return

    assert response.status_code == 200, response.text
    assert LEGACY_STANDARD_KEY not in response.text
    assert response.json()["write_only"] is True
    persisted = json.loads(dao.rows[seeded.id].data)
    assert persisted.get("write_only") is True
    assert persisted["provider"]["key"] == LEGACY_STANDARD_KEY


# --- runtime secret-resolve path MUST NOT BREAK ----------------------------------------


def test_runtime_secret_resolve_still_receives_raw_key_for_legacy_rows(monkeypatch):
    dao = _InMemoryDBESecretsDAO()
    standard = dao.seed_legacy_row(_legacy_standard_dbe())
    custom = dao.seed_legacy_row(_legacy_custom_dbe())
    client = _build_client(monkeypatch, dao)

    # Even when the run's principal is a Viewer (holds VIEW_SECRET), the runtime
    # `secret-resolve` grant receives the raw plaintext values.
    runtime_headers = {**_role_headers(DefaultRole.VIEWER), **GRANT_HEADERS}

    # 1. List with grant
    listed = client.get("/secrets/", headers=runtime_headers)
    assert listed.status_code == 200, listed.text
    by_id = {row["id"]: row for row in listed.json()}
    assert by_id[str(standard.id)]["write_only"] is True
    assert by_id[str(standard.id)]["data"]["provider"]["key"] == LEGACY_STANDARD_KEY
    assert by_id[str(custom.id)]["write_only"] is True
    assert by_id[str(custom.id)]["data"]["provider"]["key"] == LEGACY_CUSTOM_KEY
    assert (
        by_id[str(custom.id)]["data"]["provider"]["extras"]["aws_secret_access_key"]
        == LEGACY_CUSTOM_EXTRA
    )

    # 2. Read by id and slug with grant
    for ref in (str(standard.id), standard.slug):
        resp = client.get(f"/secrets/{ref}", headers=runtime_headers)
        assert resp.status_code == 200
        assert resp.json()["data"]["provider"]["key"] == LEGACY_STANDARD_KEY

    for ref in (str(custom.id), custom.slug):
        resp = client.get(f"/secrets/{ref}", headers=runtime_headers)
        assert resp.status_code == 200
        body = resp.json()
        assert body["data"]["provider"]["key"] == LEGACY_CUSTOM_KEY
        assert (
            body["data"]["provider"]["extras"]["aws_secret_access_key"]
            == LEGACY_CUSTOM_EXTRA
        )

    # 3. Direct redaction boundary check on mapped legacy rows
    for dbe, expected_key in (
        (standard, LEGACY_STANDARD_KEY),
        (custom, LEGACY_CUSTOM_KEY),
    ):
        dto = map_secrets_dbe_to_dto(secrets_dbe=dbe)
        assert dto.write_only is True
        assert dto.data.provider.key == expected_key

        redacted = project_secret_response(dto, reveal_write_only=False)
        assert redacted.data.provider.key is None
        assert redacted.value_status.configured is True
        assert redacted.value_status.preview is not None

        revealed = project_secret_response(dto, reveal_write_only=True)
        assert revealed.data.provider.key == expected_key

    # 4. After an Editor updates a legacy row with an omitted key, the runtime
    # `secret-resolve` path still receives the preserved raw key.
    updated = client.put(
        f"/secrets/{standard.id}",
        json={
            "header": {"name": "Legacy OpenAI Updated"},
            "secret": {
                "kind": "provider_key",
                "data": {"kind": "openai", "provider": {}},
            },
        },
        headers=_role_headers(DefaultRole.EDITOR),
    )
    assert updated.status_code == 200, updated.text
    assert LEGACY_STANDARD_KEY not in updated.text

    runtime_after_update = client.get(
        f"/secrets/{standard.id}", headers=runtime_headers
    )
    assert runtime_after_update.status_code == 200
    assert runtime_after_update.json()["write_only"] is True
    assert runtime_after_update.json()["data"]["provider"]["key"] == LEGACY_STANDARD_KEY


def test_updating_readable_custom_secret_into_provider_key_persists_write_only():
    dbe = SecretsDBE(
        id=uuid4(),
        slug="was-custom-secret",
        name="Was Custom",
        project_id=PROJECT_ID,
        kind=SecretKind.CUSTOM_SECRET,
        data=json.dumps(
            {"secret": {"format": "text", "content": "plain-custom-secret"}}
        ),
    )

    map_secrets_dto_to_dbe_update(
        secrets_dbe=dbe,
        update_secret_dto=UpdateSecretDTO(
            secret={
                "kind": "provider_key",
                "data": {"kind": "openai", "provider": {"key": NEW_STANDARD_KEY}},
            }
        ),
    )

    persisted = json.loads(dbe.data)
    assert persisted.get("write_only") is True
    assert persisted["provider"]["key"] == NEW_STANDARD_KEY
    assert map_secrets_dbe_to_dto(secrets_dbe=dbe).write_only is True


# --- pre-deploy cache rehydration & CreateSecretDTO unit checks ------------------------


def test_create_dto_overrules_write_only_false_for_provider_kinds():
    std_dto = CreateSecretDTO(
        header={"name": "OpenAI"},
        write_only=False,
        secret={
            "kind": "provider_key",
            "data": {"kind": "openai", "provider": {"key": NEW_STANDARD_KEY}},
        },
    )
    assert std_dto.write_only is True

    cust_dto = CreateSecretDTO(
        header={"name": "Custom"},
        write_only=False,
        secret={
            "kind": "custom_provider",
            "data": {
                "kind": "custom",
                "provider": {
                    "url": "https://gateway.example.com/v1",
                    "key": NEW_CUSTOM_KEY,
                },
                "models": [{"slug": "m1"}],
            },
        },
    )
    assert cust_dto.write_only is True


def test_cached_legacy_provider_row_with_write_only_false_fails_closed_on_rehydration():
    cached = CachedEffectiveSecrets.model_validate(
        {
            "project_id": str(PROJECT_ID),
            "secrets": [
                {
                    "id": str(uuid4()),
                    "slug": "cached-legacy-openai",
                    "kind": "provider_key",
                    "header": {"name": "OpenAI"},
                    "data": {
                        "kind": "openai",
                        "provider": {"key": LEGACY_STANDARD_KEY},
                    },
                    "write_only": False,
                },
                {
                    "id": str(uuid4()),
                    "slug": "cached-legacy-custom",
                    "kind": "custom_provider",
                    "header": {"name": "Custom"},
                    "data": {
                        "kind": "custom",
                        "provider_slug": "Custom",
                        "provider": {
                            "url": "https://gateway.example.com/v1",
                            "key": LEGACY_CUSTOM_KEY,
                        },
                        "models": [{"slug": "m1"}],
                    },
                    "write_only": False,
                },
            ],
        }
    )

    for secret in cached.secrets:
        assert isinstance(secret, SecretResponseDTO)
        assert secret.write_only is True
        public = project_secret_response(secret, reveal_write_only=False)
        assert public.data.provider.key is None
        revealed = project_secret_response(secret, reveal_write_only=True)
        assert revealed.data.provider.key in (LEGACY_STANDARD_KEY, LEGACY_CUSTOM_KEY)
