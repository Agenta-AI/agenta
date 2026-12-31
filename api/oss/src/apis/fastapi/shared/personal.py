"""Who may act on a person's own accounts: only that person, signed in.

Two checks, in this order:

- Person: the caller is a human with a browser session (an API key, personal or
  service, and a run credential are refused), and the request has an organization.
  Otherwise `403`, code `user_required`.
- Switch: the deployment switch `AGENTA_ACCESS_PERSONAL_ACCOUNTS_ENABLED` is on.
  Otherwise `403`, code `personal_accounts_disabled`, for reads too, so the screens can
  read the switch from one answer.
"""

from typing import Optional, Tuple
from uuid import UUID

from fastapi import HTTPException, Request, status

from oss.src.apis.fastapi.shared.exceptions import FORBIDDEN_EXCEPTION

from oss.src.core.access.context import get_request_access
from oss.src.core.access.dtos import PrincipalKind, RequestCredentialKind
from oss.src.core.access.principals import is_person_principal
from oss.src.core.account_choices.policy import (
    PersonalAccountsDisabled,
    personal_accounts_enabled,
)

USER_REQUIRED_CODE = "user_required"


def signed_in_person(request: Request) -> Optional[Tuple[UUID, UUID]]:
    """The organization and the person when the caller is a signed-in person (the
    Person check alone, without the switch); otherwise None."""
    access = get_request_access()
    organization_id = getattr(request.state, "organization_id", None)
    if (
        access is None
        or access.credential_kind != RequestCredentialKind.BEARER_SESSION
        or access.principal.kind != PrincipalKind.HUMAN
        or access.envelope is not None
        or not organization_id
    ):
        return None
    return UUID(str(organization_id)), access.principal.id


def require_person(request: Request) -> Tuple[UUID, UUID]:
    """The organization and the person a person route acts for, after both checks."""
    person = signed_in_person(request)
    if person is None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail={
                "code": USER_REQUIRED_CODE,
                "message": "Only you can manage your own accounts, signed in to the app.",
            },
        )
    if not personal_accounts_enabled():
        error = PersonalAccountsDisabled()
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail={"code": error.code, "message": error.message},
        )
    return person


def require_person_principal(request: Request) -> None:
    """Routes that manage a person's own identity (their profile, their personal keys)
    and service accounts: the caller must be a person, with a browser session or a
    personal key. A service key, a legacy key and a run credential (an agent run) get
    403, so no run mints a key that outlives it."""

    principal = getattr(request.state, "principal", None)
    credential_kind = getattr(request.state, "credential_kind", None)
    if (
        not is_person_principal(principal)
        or credential_kind == RequestCredentialKind.RUN_CREDENTIAL
    ):
        raise FORBIDDEN_EXCEPTION
