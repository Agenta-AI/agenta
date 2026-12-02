"""`require_person_principal`: the one guard of the routes that manage a person's own
identity (`/keys/`, `/profile`) and service accounts. Only a person passes: a browser
session or a personal key. A run credential, a service key and a legacy key get 403."""

from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi import HTTPException

from oss.src.apis.fastapi.shared.personal import require_person_principal
from oss.src.core.access.dtos import (
    PrincipalKind,
    PrincipalRef,
    RequestCredentialKind,
)
from oss.src.routers import api_key_router


def _request(kind: PrincipalKind, credential: RequestCredentialKind):
    principal = PrincipalRef(kind=kind, id=uuid4())
    return SimpleNamespace(
        state=SimpleNamespace(
            principal=principal,
            credential_kind=credential,
            user_id=str(principal.id),
            project_id=str(uuid4()),
        )
    )


@pytest.mark.parametrize(
    "kind,credential",
    [
        (PrincipalKind.HUMAN, RequestCredentialKind.BEARER_SESSION),
        (PrincipalKind.HUMAN, RequestCredentialKind.API_KEY),
    ],
)
def test_a_person_passes(kind, credential):
    require_person_principal(_request(kind, credential))


@pytest.mark.parametrize(
    "kind,credential",
    [
        (PrincipalKind.HUMAN, RequestCredentialKind.RUN_CREDENTIAL),
        (PrincipalKind.SERVICE_ACCOUNT, RequestCredentialKind.API_KEY),
        (PrincipalKind.API_KEY, RequestCredentialKind.API_KEY),
        (PrincipalKind.INSTALLATION, RequestCredentialKind.RUN_CREDENTIAL),
    ],
)
def test_anything_else_is_refused(kind, credential):
    with pytest.raises(HTTPException) as error:
        require_person_principal(_request(kind, credential))
    assert error.value.status_code == 403


async def test_an_agent_run_cannot_create_a_personal_key(monkeypatch):
    """A run credential carries its user's human principal, and every default role
    holds `EDIT_API_KEYS`: the guard is what stops a run from minting a key that acts
    as the user and outlives the run."""

    created = []

    async def _create(**kwargs):
        created.append(kwargs)
        return "k.secret"

    async def _allow(**kwargs):
        return True

    monkeypatch.setattr(api_key_router.api_key_service, "create_api_key", _create)
    monkeypatch.setattr(api_key_router, "check_action_access", _allow)

    with pytest.raises(HTTPException) as error:
        await api_key_router.create_api_key(
            _request(PrincipalKind.HUMAN, RequestCredentialKind.RUN_CREDENTIAL)
        )
    assert error.value.status_code == 403
    assert created == []
