"""Confinement of credentials issued to non-platform workflow service URLs.

A workflow invocation targeting a URL outside ``AGENTA_SERVICES_URL`` receives a
``Secret`` token confined to ``service-callback``: it may verify/refresh via
``/access/permissions/check`` and export traces via ``/otlp/v1/traces``, cannot be
re-minted into a general-purpose credential, and is refused on every other API route.
Platform-owned service URLs continue to receive a general-purpose credential carrying
``secret-resolve``.
"""

from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from jwt import decode, encode

import oss.src.core.workflows.service as workflows_service_module
from oss.src.apis.fastapi.access import router as access_router_module
from oss.src.apis.fastapi.access.router import AccessRouter
from oss.src.core.access.dtos import Decision, DecisionReason
from oss.src.core.workflows.service import WorkflowsService
from oss.src.middlewares import auth
from oss.src.utils.exceptions import UnauthorizedException
from oss.tests.pytest.utils.principals import (
    envelope_for_claims,
    make_envelope,
    register_allowing_access_service,
)


SECRET_KEY = "unit-test-secret-key-with-32-bytes"
SERVICES_URL = "https://agenta.example.com/services"
ORGANIZATION_ID = uuid4()
PROJECT_ID = uuid4()
USER_ID = uuid4()


@pytest.fixture(autouse=True)
def _configure_env(monkeypatch):
    register_allowing_access_service(monkeypatch)
    monkeypatch.setattr(auth, "_SECRET_KEY", SECRET_KEY)
    monkeypatch.setattr(auth, "_SECRET_TOKEN_KEY", SECRET_KEY)
    monkeypatch.setattr(
        workflows_service_module.env.agenta, "services_url", SERVICES_URL
    )


def _claims(credentials: str) -> dict:
    assert credentials.startswith("Secret ")
    return decode(
        jwt=credentials.removeprefix("Secret "),
        key=SECRET_KEY,
        algorithms=["HS256"],
        options={"verify_aud": False},
    )


def _http_request(
    path: str,
    *,
    method: str = "GET",
    header_name: str = "Authorization",
    credentials: str = "",
) -> Request:
    headers = (
        [(header_name.lower().encode(), credentials.encode())] if credentials else []
    )
    return Request(
        {
            "type": "http",
            "method": method,
            "path": path,
            "headers": headers,
            "query_string": b"",
            "scheme": "http",
            "server": ("testserver", 80),
            "root_path": "",
        }
    )


async def _prepare_invoke_credentials(monkeypatch, *, revision_url: str) -> str:
    monkeypatch.setattr(
        workflows_service_module,
        "get_project_by_id",
        AsyncMock(
            return_value=SimpleNamespace(
                workspace_id=ORGANIZATION_ID, organization_id=ORGANIZATION_ID
            )
        ),
    )

    service = WorkflowsService(workflows_dao=AsyncMock())
    service._ensure_request_revision = AsyncMock(return_value=None)
    service._stamp_session_context = AsyncMock()
    service._get_revision_data = lambda request: SimpleNamespace(
        parameters=None, url=revision_url, uri=None
    )

    envelope = make_envelope(
        principal_id=USER_ID,
        project_id=PROJECT_ID,
        organization_id=ORGANIZATION_ID,
    )
    credentials, _ = await service._prepare_invoke(
        project_id=PROJECT_ID,
        user_id=USER_ID,
        request=SimpleNamespace(session_id=None, meta=None),
        envelope=envelope,
        run_deadline=None,
    )
    return credentials


@pytest.fixture
def api_client(monkeypatch):
    class _AllowingAccess:
        async def check_request(self, **kwargs):
            return Decision(allowed=True, reason=DecisionReason.ROLE)

    async def _allow_resource(**kwargs):
        return True

    monkeypatch.setattr(
        access_router_module, "get_access_service", lambda: _AllowingAccess()
    )
    monkeypatch.setattr(access_router_module, "_check_resource_access", _allow_resource)

    app = FastAPI()
    app.middleware("http")(auth.auth_middleware)
    app.include_router(AccessRouter().router, prefix="/access")

    @app.post("/otlp/v1/traces")
    async def otlp_ingest(request: Request):
        return {"audience": auth.request_audience(request)}

    @app.post("/organizations/{organization_id}/transfer/{new_owner_id}")
    async def transfer_org(organization_id: str, new_owner_id: str):
        return {"transferred": True}

    @app.get("/organizations/")
    async def list_orgs():
        return {"organizations": []}

    @app.get("/projects/")
    async def list_projects():
        return {"projects": []}

    @app.post("/api-keys/")
    async def create_api_key():
        return {"api_key": "created"}

    @app.get("/admin/accounts")
    async def admin_accounts():
        return {"accounts": []}

    @app.get("/vault/v1/secrets/")
    async def vault_secrets(request: Request):
        return {
            "has_secret_resolve": auth.request_has_grant(
                request, auth.SECRET_RESOLVE_GRANT
            )
        }

    @app.get("/secrets/")
    async def secrets(request: Request):
        return {
            "has_secret_resolve": auth.request_has_grant(
                request, auth.SECRET_RESOLVE_GRANT
            )
        }

    @app.post("/gateways/credentials")
    async def gateway_credentials():
        return {"credentials": "Secret gateway"}

    @app.post("/gateways/mcps/credentials/agenta")
    async def mcp_agenta_credentials():
        return {"credentials": "Secret mcp"}

    @app.post("/gateways/llms/builtin/v1/chat/completions")
    async def builtin_llm():
        return {"ok": True}

    @app.post("/workflows/revisions/resolve")
    async def resolve_revision():
        return {"ok": True}

    @app.post("/sessions/interactions/{interaction_id}/respond")
    async def respond_interaction(interaction_id: str):
        return {"ok": True}

    return TestClient(app)


@pytest.mark.asyncio
async def test_non_platform_invoke_issues_service_callback_token_and_blocks_sensitive_routes(
    monkeypatch, api_client
):
    credentials = await _prepare_invoke_credentials(
        monkeypatch, revision_url="https://tenant.example/custom-workflow"
    )
    claims = _claims(credentials)
    assert claims["aud"] == auth.SERVICE_CALLBACK_TOKEN_AUDIENCE
    assert "grants" not in claims
    assert claims["gateway_run_id"] is None
    assert "run_accounts" not in claims

    sensitive_calls = [
        ("POST", f"/organizations/{ORGANIZATION_ID}/transfer/{uuid4()}"),
        ("GET", "/organizations/"),
        ("GET", "/projects/"),
        ("POST", "/api-keys/"),
        ("GET", "/vault/v1/secrets/"),
        ("GET", "/secrets/"),
        ("POST", "/gateways/credentials"),
        ("POST", "/gateways/mcps/credentials/agenta"),
        ("POST", "/workflows/revisions/resolve"),
        ("POST", "/sessions/interactions/inter-1/respond"),
    ]
    for method, path in sensitive_calls:
        response = api_client.request(
            method, path, headers={"Authorization": credentials}
        )
        assert response.status_code == 401, (method, path, response.text)
        assert response.json()["detail"]["reason"] == "audience_mismatch"

    admin_response = api_client.get(
        "/admin/accounts", headers={"Authorization": credentials}
    )
    assert admin_response.status_code == 404

    gateway_response = api_client.post(
        "/gateways/llms/builtin/v1/chat/completions",
        headers={"X-AG-Credentials": credentials},
    )
    assert gateway_response.status_code == 401
    assert gateway_response.json()["detail"]["reason"] == "audience_mismatch"


@pytest.mark.asyncio
async def test_non_platform_invoke_token_allows_callbacks_and_cannot_remint_wider(
    monkeypatch, api_client
):
    credentials = await _prepare_invoke_credentials(
        monkeypatch, revision_url="https://tenant.example/custom-workflow"
    )

    # OTLP trace export succeeds with the service-callback token.
    trace_resp = api_client.post(
        "/otlp/v1/traces", headers={"Authorization": credentials}
    )
    assert trace_resp.status_code == 200
    assert trace_resp.json() == {"audience": auth.SERVICE_CALLBACK_TOKEN_AUDIENCE}

    # Permission check succeeds and re-mints a token that stays confined to service-callback.
    check_resp = api_client.get(
        "/access/permissions/check",
        params={"action": "run_service", "resource_type": "service"},
        headers={"Authorization": credentials},
    )
    assert check_resp.status_code == 200, check_resp.text
    body = check_resp.json()
    assert body["effect"] == "allow"

    reminted = body["credentials"]
    reminted_claims = _claims(reminted)
    assert reminted_claims["aud"] == auth.SERVICE_CALLBACK_TOKEN_AUDIENCE
    assert "grants" not in reminted_claims

    # The re-minted token is still rejected on sensitive routes.
    transfer_resp = api_client.post(
        f"/organizations/{ORGANIZATION_ID}/transfer/{uuid4()}",
        headers={"Authorization": reminted},
    )
    assert transfer_resp.status_code == 401
    assert transfer_resp.json()["detail"]["reason"] == "audience_mismatch"

    secrets_resp = api_client.get(
        "/vault/v1/secrets/",
        headers={"Authorization": reminted},
    )
    assert secrets_resp.status_code == 401
    assert secrets_resp.json()["detail"]["reason"] == "audience_mismatch"


@pytest.mark.asyncio
async def test_platform_invoke_still_issues_general_purpose_token_with_secret_resolve(
    monkeypatch, api_client
):
    credentials = await _prepare_invoke_credentials(
        monkeypatch, revision_url=f"{SERVICES_URL}/agent/v0"
    )
    claims = _claims(credentials)
    assert "aud" not in claims
    assert claims["grants"] == [auth.SECRET_RESOLVE_GRANT]
    assert claims["gateway_run_id"] is not None

    vault_resp = api_client.get(
        "/vault/v1/secrets/", headers={"Authorization": credentials}
    )
    assert vault_resp.status_code == 200
    assert vault_resp.json() == {"has_secret_resolve": True}

    check_resp = api_client.get(
        "/access/permissions/check",
        params={"action": "run_service", "resource_type": "service"},
        headers={"Authorization": credentials},
    )
    assert check_resp.status_code == 200
    reminted_claims = _claims(check_resp.json()["credentials"])
    assert "aud" not in reminted_claims
    assert reminted_claims["grants"] == [auth.SECRET_RESOLVE_GRANT]

    trace_resp = api_client.post(
        "/otlp/v1/traces", headers={"Authorization": credentials}
    )
    assert trace_resp.status_code == 200
    assert trace_resp.json() == {"audience": None}


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "path",
    [
        "/access/permissions/check",
        "/api/access/permissions/check",
        "/otlp/v1/traces",
        "/api/otlp/v1/traces",
    ],
)
async def test_service_callback_token_verifies_on_allowed_paths(path):
    token = await auth.sign_secret_token(
        run_deadline=None,
        user_id=str(USER_ID),
        project_id=str(PROJECT_ID),
        organization_id=str(ORGANIZATION_ID),
        audience=auth.SERVICE_CALLBACK_TOKEN_AUDIENCE,
        envelope=envelope_for_claims(
            user_id=USER_ID,
            project_id=PROJECT_ID,
            organization_id=ORGANIZATION_ID,
        ),
    )
    request = _http_request(path, credentials=f"Secret {token}")
    await auth.verify_secret_token(request=request, secret_token=token)
    assert auth.request_audience(request) == auth.SERVICE_CALLBACK_TOKEN_AUDIENCE
    assert request.state.token_grants == ()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "path",
    [
        "/access/permissions/check/extra",
        "/access/roles",
        "/otlp/v1/traces/extra",
        "/otlp/v1/metrics",
        "/organizations/123/transfer/456",
        "/api/organizations/123/transfer/456",
        "/vault/v1/secrets/",
        "/secrets/",
        "/gateways/credentials",
        "/gateways/llms/builtin/v1/chat/completions",
        "/workflows/revisions/resolve",
    ],
)
async def test_service_callback_token_is_refused_on_disallowed_paths(path):
    token = await auth.sign_secret_token(
        run_deadline=None,
        user_id=str(USER_ID),
        project_id=str(PROJECT_ID),
        organization_id=str(ORGANIZATION_ID),
        audience=auth.SERVICE_CALLBACK_TOKEN_AUDIENCE,
        envelope=envelope_for_claims(
            user_id=USER_ID,
            project_id=PROJECT_ID,
            organization_id=ORGANIZATION_ID,
        ),
    )
    request = _http_request(path, credentials=f"Secret {token}")
    with pytest.raises(UnauthorizedException) as raised:
        await auth.verify_secret_token(request=request, secret_token=token)
    assert raised.value.status_code == 401
    assert raised.value.detail["reason"] == "audience_mismatch"


@pytest.mark.asyncio
async def test_forged_service_callback_token_with_grants_is_refused():
    expiry = datetime.now(timezone.utc) + timedelta(seconds=600)
    forged = encode(
        payload={
            "user_id": str(USER_ID),
            "project_id": str(PROJECT_ID),
            "organization_id": str(ORGANIZATION_ID),
            "aud": auth.SERVICE_CALLBACK_TOKEN_AUDIENCE,
            "grants": [auth.SECRET_RESOLVE_GRANT],
            "exp": int(expiry.timestamp()),
        },
        key=SECRET_KEY,
        algorithm="HS256",
    )
    request = _http_request("/access/permissions/check", credentials=f"Secret {forged}")
    with pytest.raises(UnauthorizedException) as raised:
        await auth.verify_secret_token(request=request, secret_token=forged)
    assert raised.value.status_code == 401
    assert raised.value.detail["reason"] == "invalid_token"
