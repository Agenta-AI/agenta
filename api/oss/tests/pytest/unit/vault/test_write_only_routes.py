"""Every vault route redacts write-only values for users; only the runtime grant reads them.

Drives the real `VaultRouter` + `VaultService` over an in-memory DAO, with the permission
check monkeypatched. The caller's principal is simulated by a test
middleware: requests with the `x-test-grant` header carry the secret-resolve grant (the
platform runtime); requests without it are ordinary user principals (session/ApiKey).
"""

import json
from datetime import datetime, timedelta, timezone
from uuid import uuid4

import pytest
from jwt import encode
from fastapi import FastAPI, HTTPException
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient

import oss.src.middlewares.auth as auth_module
from oss.src.apis.fastapi.vault import router as vault_router_module
from oss.src.apis.fastapi.vault.router import VaultRouter
from oss.src.core.secrets.dtos import SecretResponseDTO
from oss.src.core.secrets.services import VaultService
from oss.src.core.secrets.claude_token import ClaudeTokenClient
from oss.src.core.secrets.subscription_login import SubscriptionLoginRunnerClient
from oss.src.core.secrets.subscription_service import SubscriptionLoginService
from oss.src.middlewares.auth import SECRET_RESOLVE_GRANT
from oss.tests.pytest.utils.principals import envelope_for_claims
from oss.tests.pytest.utils.organization_secrets import (
    load_effective_from_list,
    open_plain_effective,
    owner_scope,
)


def _vault_router(vault_service: VaultService) -> VaultRouter:
    """The router as the entrypoint wires it, with a runner client nothing here calls."""
    return VaultRouter(
        vault_service=vault_service,
        subscription_login_service=SubscriptionLoginService(
            vault_service=vault_service,
            runner_client=SubscriptionLoginRunnerClient(base_url="", token=""),
            claude_token_client=ClaudeTokenClient(),
        ),
    )


PROJECT_ID = str(uuid4())
USER_ID = str(uuid4())
ORGANIZATION_ID = str(uuid4())

KEY = "sk-test-openai-secret"


class _FakeSecretsDAO:
    load_effective = load_effective_from_list
    open_effective = open_plain_effective

    def __init__(self):
        self.records: dict = {}

    async def create(
        self,
        *,
        owner,
        create_secret_dto,
        **_kwargs,
    ):
        project_id, organization_id = owner_scope(owner)
        record = SecretResponseDTO(
            id=uuid4(),
            slug=create_secret_dto.slug,
            kind=create_secret_dto.secret.kind,
            data=create_secret_dto.secret.data.model_dump(exclude_none=True),
            header=create_secret_dto.header,
            write_only=bool(create_secret_dto.write_only),
        )
        self.records[str(record.id)] = record
        return record

    async def list(
        self,
        *,
        owner,
        **_kwargs,
    ):
        project_id, organization_id = owner_scope(owner)
        return list(self.records.values())

    async def get_by_id(
        self,
        *,
        owner,
        secret_id,
        **_kwargs,
    ):
        project_id, organization_id = owner_scope(owner)
        return self.records.get(str(secret_id))

    async def get_by_slug(
        self,
        *,
        owner,
        secret_slug,
        **_kwargs,
    ):
        project_id, organization_id = owner_scope(owner)
        return next(
            (r for r in self.records.values() if r.slug == secret_slug),
            None,
        )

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
        project_id, organization_id = owner_scope(owner)
        stored = self.records.get(str(secret_id))
        if stored is None:
            return None

        # Production resolves the update against the row under the write lock; the fake
        # does the same at the same point, so keep-on-omit is exercised, not skipped.
        if resolve_update is not None:
            update_secret_dto = resolve_update(stored, update_secret_dto)

        updated = stored.model_copy(
            update={
                "header": update_secret_dto.header or stored.header,
            }
        )
        if update_secret_dto.secret is not None:
            updated.kind = update_secret_dto.secret.kind
            updated.data = update_secret_dto.secret.data

        self.records[str(secret_id)] = updated
        return updated

    async def delete(
        self,
        *,
        owner,
        secret_id,
        authorize_delete=None,
        **_kwargs,
    ):
        project_id, organization_id = owner_scope(owner)
        stored = self.records.get(str(secret_id))
        if stored is not None and authorize_delete is not None:
            authorize_delete(stored)
        self.records.pop(str(secret_id), None)


@pytest.fixture(name="harness")
def _harness(monkeypatch):
    dao = _FakeSecretsDAO()

    async def _allow(**kwargs):
        return True

    monkeypatch.setattr(vault_router_module, "check_action_access", _allow)

    app = FastAPI()

    @app.middleware("http")
    async def _principal(request, call_next):
        request.state.user_id = USER_ID
        request.state.project_id = PROJECT_ID
        if request.headers.get("x-test-grant"):
            request.state.token_grants = (SECRET_RESOLVE_GRANT,)
        return await call_next(request)

    app.include_router(_vault_router(VaultService(dao)).router)

    return TestClient(app)


GRANT = {"x-test-grant": "1"}


def _create(client, write_only=None, key=KEY):
    body = {
        "header": {"name": "OpenAI"},
        "secret": {
            "kind": "provider_key",
            "data": {"kind": "openai", "provider": {"key": key}},
        },
    }
    if write_only is not None:
        body["write_only"] = write_only
    response = client.post("/secrets/", json=body)
    assert response.status_code == 200, response.text
    return response.json()


def test_create_echo_is_redacted_for_a_write_only_secret(harness):
    client = harness

    created = _create(client, write_only=True)

    assert created["write_only"] is True
    assert "key" not in created["data"]["provider"]
    assert created["value_status"]["configured"] is True
    assert created["value_status"]["preview"] == "sk-****et"
    assert KEY not in str(created)


def test_create_without_the_flag_defaults_to_write_only(harness):
    client = harness

    created = _create(client)

    assert created["write_only"] is True
    assert "key" not in created["data"]["provider"]


def _create_custom_secret(client, write_only=None, content="readable-custom-value"):
    body = {
        "header": {"name": "Custom Secret"},
        "secret": {
            "kind": "custom_secret",
            "data": {"secret": {"format": "text", "content": content}},
        },
    }
    if write_only is not None:
        body["write_only"] = write_only
    response = client.post("/secrets/", json=body)
    assert response.status_code == 200, response.text
    return response.json()


def test_create_with_explicit_false_returns_no_value(harness):
    client = harness

    created = _create_custom_secret(client, write_only=False)

    assert "content" not in created["data"]["secret"]
    assert created["write_only"] is True
    assert created["value_status"]["configured"] is True
    assert created["value_status"]["preview"] == "rea****ue"
    assert "readable-custom-value" not in json.dumps(created)


def test_read_is_redacted_for_users_and_plaintext_for_the_grant(harness):
    client = harness
    created = _create(client, write_only=True)

    user_read = client.get(f"/secrets/{created['id']}")
    assert user_read.status_code == 200
    assert "key" not in user_read.json()["data"]["provider"]

    runtime_read = client.get(f"/secrets/{created['id']}", headers=GRANT)
    assert runtime_read.status_code == 200
    assert runtime_read.json()["data"]["provider"]["key"] == KEY


def test_list_is_redacted_for_users(harness):
    client = harness
    _create(client, write_only=True)

    listed = client.get("/secrets/")
    assert listed.status_code == 200
    (secret,) = listed.json()
    assert "key" not in secret["data"]["provider"]
    assert secret["value_status"]["configured"] is True
    assert KEY not in listed.text


def test_grant_list_gets_plaintext(harness):
    client = harness
    _create(client, write_only=True)

    runtime_list = client.get("/secrets/", headers=GRANT)
    assert runtime_list.status_code == 200
    (secret,) = runtime_list.json()
    assert secret["data"]["provider"]["key"] == KEY


def test_update_echo_is_redacted_and_omitted_key_keeps_the_stored_value(harness):
    client = harness
    created = _create(client, write_only=True)

    updated = client.put(
        f"/secrets/{created['id']}",
        json={
            "header": {"name": "OpenAI (renamed)"},
            "secret": {
                "kind": "provider_key",
                "data": {"kind": "openai", "provider": {}},
            },
        },
    )
    assert updated.status_code == 200, updated.text
    assert "key" not in updated.json()["data"]["provider"]
    assert updated.json()["header"]["name"] == "OpenAI (renamed)"

    # The grant read proves the stored value survived the value-less update.
    runtime_read = client.get(f"/secrets/{created['id']}", headers=GRANT)
    assert runtime_read.json()["data"]["provider"]["key"] == KEY


def test_explicit_empty_string_key_is_rejected(harness):
    client = harness
    created = _create(client, write_only=True)

    updated = client.put(
        f"/secrets/{created['id']}",
        json={
            "header": {"name": "OpenAI (edited in today's UI)"},
            "secret": {
                "kind": "provider_key",
                "data": {"kind": "openai", "provider": {"key": ""}},
            },
        },
    )
    assert updated.status_code == 400, updated.text

    runtime_read = client.get(f"/secrets/{created['id']}", headers=GRANT)
    assert runtime_read.json()["data"]["provider"]["key"] == KEY


def test_write_only_cannot_be_disabled_over_the_api(harness):
    client = harness
    created = _create(client, write_only=True)

    response = client.put(f"/secrets/{created['id']}", json={"write_only": False})

    assert response.status_code == 422
    assert "cannot be updated" in response.text


def test_readable_secret_is_masked_on_every_user_read(harness):
    client = harness
    created = _create_custom_secret(client, write_only=False)

    listed = client.get("/secrets/")
    read = client.get(f"/secrets/{created['id']}")
    by_slug = client.get(f"/secrets/{created['slug']}")
    updated = client.put(
        f"/secrets/{created['id']}", json={"header": {"name": "Renamed"}}
    )

    for response in (listed, read, by_slug, updated):
        assert response.status_code == 200, response.text
        assert "readable-custom-value" not in response.text
    (secret,) = listed.json()
    assert secret["value_status"]["configured"] is True
    assert secret["write_only"] is True


def test_readable_secret_reaches_the_grant_in_full(harness):
    client = harness
    created = _create_custom_secret(client, write_only=False)

    runtime_read = client.get(f"/secrets/{created['id']}", headers=GRANT)
    (runtime_listed,) = client.get("/secrets/", headers=GRANT).json()

    assert runtime_read.json()["data"]["secret"]["content"] == "readable-custom-value"
    assert runtime_read.json()["write_only"] is False
    assert runtime_listed["data"]["secret"]["content"] == "readable-custom-value"


def test_delete_still_works(harness):
    client = harness
    created = _create(client, write_only=True)

    assert client.delete(f"/secrets/{created['id']}").status_code == 204
    assert client.get(f"/secrets/{created['id']}").status_code == 404


def test_kind_or_family_change_without_a_new_value_is_400(harness):
    client = harness
    created = _create(client, write_only=True)

    response = client.put(
        f"/secrets/{created['id']}",
        json={
            "secret": {
                "kind": "provider_key",
                "data": {"kind": "anthropic", "provider": {}},
            }
        },
    )

    assert response.status_code == 400
    assert "credential value" in response.json()["detail"]


def test_explicit_blank_credential_has_a_clear_400(harness):
    client = harness
    created = _create(client, write_only=True)

    response = client.put(
        f"/secrets/{created['id']}",
        json={
            "secret": {
                "kind": "provider_key",
                "data": {"kind": "openai", "provider": {"key": ""}},
            }
        },
    )

    assert response.status_code == 400
    assert response.json()["detail"] == (
        "Credential values cannot be blank. Omit an unchanged credential field or provide a "
        "new value."
    )


# --- real signed tokens through the real verifier --------------------------------------

SECRET_KEY = "unit-test-secret-key-with-32-bytes"


@pytest.fixture(name="token_client")
def _token_client(monkeypatch):
    """Same router harness, but the principal comes from a REAL `Secret` token run
    through the real `verify_secret_token` — nothing injects `token_grants` directly."""
    monkeypatch.setattr(auth_module, "_SECRET_KEY", SECRET_KEY)
    monkeypatch.setattr(auth_module, "_SECRET_TOKEN_KEY", SECRET_KEY)

    dao = _FakeSecretsDAO()

    async def _allow(**kwargs):
        return True

    monkeypatch.setattr(vault_router_module, "check_action_access", _allow)

    app = FastAPI()

    @app.middleware("http")
    async def _authenticate(request, call_next):
        header = request.headers.get("authorization", "")
        if not header.startswith("Secret "):
            return JSONResponse({"detail": "Unauthorized"}, status_code=401)
        try:
            await auth_module.verify_secret_token(request, header[len("Secret ") :])
        except HTTPException as exc:
            return JSONResponse({"detail": "Unauthorized"}, status_code=exc.status_code)
        return await call_next(request)

    app.include_router(_vault_router(VaultService(dao)).router)

    return TestClient(app)


def _auth(token):
    return {"Authorization": f"Secret {token}"}


@pytest.mark.asyncio
async def test_real_tokens_grant_and_deny_plaintext(token_client):
    plain = await auth_module.sign_secret_token(
        run_deadline=None,
        user_id=USER_ID,
        project_id=PROJECT_ID,
        organization_id=ORGANIZATION_ID,
        envelope=envelope_for_claims(
            user_id=USER_ID, project_id=PROJECT_ID, organization_id=ORGANIZATION_ID
        ),
    )
    granted = await auth_module.sign_secret_token(
        run_deadline=None,
        user_id=USER_ID,
        project_id=PROJECT_ID,
        grants=[SECRET_RESOLVE_GRANT],
        organization_id=ORGANIZATION_ID,
        envelope=envelope_for_claims(
            user_id=USER_ID, project_id=PROJECT_ID, organization_id=ORGANIZATION_ID
        ),
    )

    created = token_client.post(
        "/secrets/",
        json={
            "header": {"name": "OpenAI"},
            "secret": {
                "kind": "provider_key",
                "data": {"kind": "openai", "provider": {"key": KEY}},
            },
            "write_only": True,
        },
        headers=_auth(plain),
    )
    assert created.status_code == 200, created.text
    assert "key" not in created.json()["data"]["provider"]
    secret_id = created.json()["id"]

    ungranted_read = token_client.get(f"/secrets/{secret_id}", headers=_auth(plain))
    assert ungranted_read.status_code == 200
    assert "key" not in ungranted_read.json()["data"]["provider"]

    granted_read = token_client.get(f"/secrets/{secret_id}", headers=_auth(granted))
    assert granted_read.status_code == 200
    assert granted_read.json()["data"]["provider"]["key"] == KEY

    granted_list = token_client.get("/secrets/", headers=_auth(granted))
    (listed,) = granted_list.json()
    assert listed["data"]["provider"]["key"] == KEY


@pytest.mark.asyncio
async def test_expired_granted_token_is_rejected(token_client):
    # Encoded here rather than through `sign_secret_token`, which only ever issues a live
    # token; what is under test is the middleware refusing an expired one, grant or not.
    expired = encode(
        payload={
            "user_id": USER_ID,
            "project_id": PROJECT_ID,
            "grants": [SECRET_RESOLVE_GRANT],
            "exp": int(
                (datetime.now(timezone.utc) - timedelta(seconds=60)).timestamp()
            ),
        },
        key=auth_module._SECRET_KEY,
        algorithm="HS256",
    )

    response = token_client.get("/secrets/", headers=_auth(expired))

    assert response.status_code == 401


# --- schema + never-echo ---------------------------------------------------------------


def test_openapi_documents_the_write_only_contract(harness):
    client = harness

    schemas = client.app.openapi()["components"]["schemas"]

    for field in ("write_only", "value_status"):
        assert field in schemas["PublicSecretResponseDTO"]["properties"]
    assert "write_only" in schemas["CreateSecretDTO"]["properties"]
    assert "write_only" not in schemas["UpdateSecretDTO"]["properties"]


CANARY = "sk-CANARY-DO-NOT-ECHO-abc123"


def test_malformed_create_never_echoes_the_submitted_key(harness):
    client = harness

    response = client.post(
        "/secrets/",
        json={
            "header": {"name": "x"},
            "secret": {
                "kind": "invalid_kind",
                "data": {"kind": "openai", "provider": {"key": CANARY}},
            },
        },
    )

    assert response.status_code == 422
    assert CANARY not in response.text


def test_write_only_custom_secret_keeps_default_environment_metadata(harness):
    response = harness.post(
        "/secrets/",
        json={
            "header": {"name": "GitHub token"},
            "slug": "github-token",
            "write_only": True,
            "secret": {
                "kind": "custom_secret",
                "data": {
                    "secret": {
                        "format": "text",
                        "content": "github-secret-value",
                        "default_env_var": "GITHUB_TOKEN",
                    }
                },
            },
        },
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["data"]["secret"]["default_env_var"] == "GITHUB_TOKEN"
    assert "content" not in body["data"]["secret"]


def test_custom_secret_update_keeps_omitted_default_environment_metadata(harness):
    created = harness.post(
        "/secrets/",
        json={
            "header": {"name": "GitHub token"},
            "slug": "github-token-update",
            "write_only": True,
            "secret": {
                "kind": "custom_secret",
                "data": {
                    "secret": {
                        "format": "text",
                        "content": "old",
                        "default_env_var": "GITHUB_TOKEN",
                    }
                },
            },
        },
    ).json()
    updated = harness.put(
        f"/secrets/{created['id']}",
        json={
            "secret": {
                "kind": "custom_secret",
                "data": {"secret": {"format": "text", "content": "new"}},
            }
        },
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["data"]["secret"]["default_env_var"] == "GITHUB_TOKEN"
