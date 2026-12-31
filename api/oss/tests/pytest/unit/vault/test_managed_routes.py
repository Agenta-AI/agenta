from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from oss.src.apis.fastapi.vault import router as router_module
from oss.src.apis.fastapi.vault.router import VaultRouter
from oss.src.core.secrets.dtos import SecretResponseDTO
from oss.src.core.secrets.managed import SecretManagementDTO, SecretManager
from oss.src.core.secrets.services import VaultService
from oss.src.core.secrets.claude_token import ClaudeTokenClient
from oss.src.core.secrets.subscription_login import SubscriptionLoginRunnerClient
from oss.src.core.secrets.subscription_service import SubscriptionLoginService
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


class _DAO:
    load_effective = load_effective_from_list
    open_effective = open_plain_effective

    def __init__(self):
        self.record = SecretResponseDTO(
            id=uuid4(),
            slug="managed",
            kind="provider_key",
            data={"kind": "openai", "provider": {"key": "sk-managed"}},
            header={"name": "Managed"},
            write_only=False,
            management=SecretManagementDTO(
                manager=SecretManager.STARTER_CREDITS_BRIDGE
            ),
        )

    async def list(
        self,
        *,
        owner,
        **_kwargs,
    ):
        project_id, organization_id = owner_scope(owner)
        return [self.record]

    async def get_by_id(
        self,
        *,
        owner,
        secret_id,
        **_kwargs,
    ):
        project_id, organization_id = owner_scope(owner)
        return self.record if secret_id == self.record.id else None

    async def get_by_slug(
        self,
        *,
        owner,
        secret_slug,
        **_kwargs,
    ):
        project_id, organization_id = owner_scope(owner)
        return self.record if secret_slug == self.record.slug else None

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
        if resolve_update:
            resolve_update(self.record, update_secret_dto)
        return self.record

    async def delete(
        self,
        *,
        owner,
        secret_id,
        authorize_delete=None,
        **_kwargs,
    ):
        project_id, organization_id = owner_scope(owner)
        if authorize_delete:
            authorize_delete(self.record)


@pytest.fixture
def client(monkeypatch):
    async def allow(**kwargs):
        return True

    monkeypatch.setattr(router_module, "check_action_access", allow)
    app = FastAPI()

    @app.middleware("http")
    async def principal(request, call_next):
        request.state.user_id = USER_ID
        request.state.project_id = PROJECT_ID
        return await call_next(request)

    app.include_router(_vault_router(VaultService(_DAO())).router)
    return TestClient(app)


def test_public_response_exposes_policy_without_manager(client):
    response = client.get("/secrets/")
    assert response.status_code == 200
    management = response.json()[0]["management"]
    assert management == {"policy": "manager_only"}
    assert "manager" not in management


def test_managed_update_and_delete_are_conflicts(client):
    secret = client.get("/secrets/").json()[0]
    update = client.put(
        f"/secrets/{secret['id']}",
        json={"header": {"name": "No"}},
    )
    delete = client.delete(f"/secrets/{secret['id']}")
    assert update.status_code == 409
    assert delete.status_code == 409


@pytest.mark.parametrize("field", ["management", "managed_by"])
def test_public_requests_reject_management_fields(client, field):
    response = client.post(
        "/secrets/",
        json={
            "header": {"name": "Mine"},
            "secret": {
                "kind": "provider_key",
                "data": {"kind": "openai", "provider": {"key": "sk-mine"}},
            },
            field: {"manager": "starter-credits-bridge"},
        },
    )
    assert response.status_code == 422
