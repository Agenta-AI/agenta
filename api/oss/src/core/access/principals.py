"""Pure helpers for the run envelope. No I/O.

The envelope has one JSON shape, used for the token claims and for the stored
`run_envelope` jsonb (the jsonb adds `"v": 1`):

    {
      "principal":    {"kind": "api_key", "id": "<uuid>"},
      "restrictions": {"agent": null},
      "authority":    {"organization_id": "<uuid>", "project_id": "<uuid>", "linked_user_id": null},
      "run":          {"run_id": null, "parent_run_id": null, "origin": "api", "origin_id": "<key id>"},
      "sender":       {"user_id": "<uuid>", "external_key": null},
      "approved_by":  {"principal": {...}, "user_id": "<uuid>", "external_key": null}
    }

`approved_by` carries `"is_run_credential": true` only when it is true; no stored
envelope carries it (`approval_from_request`).

`sender` and `approved_by` are absent when `None`. The envelope holds identity only,
never a secret value.
"""

from typing import Any, Dict, Optional
from uuid import UUID

from pydantic import ValidationError

from oss.src.core.access.dtos import (
    RequestAccess,
    Decision,
    PrincipalKind,
    PrincipalRef,
    RequestCredentialKind,
    RunApproval,
    RunAuthority,
    RunContext,
    RunEnvelope,
    RunOrigin,
    RunRestrictions,
    RunSender,
)
from oss.src.core.access.types import InvalidRunClaims


ENVELOPE_VERSION = 1

# The top-level claim keys of the envelope. A token carries them next to the scope
# claims (`user_id`, `project_id`, ...); `envelope_from_claims` reads only these.
ENVELOPE_CLAIM_KEYS = (
    "principal",
    "restrictions",
    "authority",
    "run",
    "sender",
    "approved_by",
)

_REQUIRED_CLAIM_KEYS = ("principal", "restrictions", "authority", "run")


def envelope_to_claims(*, envelope: RunEnvelope) -> Dict[str, Any]:
    authority = envelope.authority
    claims: Dict[str, Any] = {
        "principal": authority.principal.model_dump(mode="json"),
        "restrictions": authority.restrictions.model_dump(mode="json"),
        "authority": {
            "organization_id": str(authority.organization_id),
            "project_id": str(authority.project_id),
            "linked_user_id": (
                str(authority.linked_user_id)
                if authority.linked_user_id is not None
                else None
            ),
        },
        "run": envelope.context.model_dump(mode="json"),
    }
    if envelope.sender is not None:
        claims["sender"] = envelope.sender.model_dump(mode="json")
    if envelope.approved_by is not None:
        claims["approved_by"] = envelope.approved_by.model_dump(mode="json")
    return claims


def envelope_from_claims(*, claims: Dict[str, Any]) -> Optional[RunEnvelope]:
    """`None` when the claims carry no `principal`. Raises `InvalidRunClaims` when the
    shape or a value is not valid (unknown kind or origin, an extra key, a missing
    block)."""

    if not isinstance(claims, dict) or "principal" not in claims:
        return None

    extra = set(claims) - set(ENVELOPE_CLAIM_KEYS)
    if extra:
        raise InvalidRunClaims("run claims carry unknown keys")

    missing = [key for key in _REQUIRED_CLAIM_KEYS if key not in claims]
    if missing:
        raise InvalidRunClaims("run claims are incomplete")

    try:
        authority_block = claims["authority"]
        if not isinstance(authority_block, dict):
            raise InvalidRunClaims("run claims are not valid")
        authority = RunAuthority(
            principal=PrincipalRef.model_validate(claims["principal"]),
            restrictions=RunRestrictions.model_validate(claims["restrictions"]),
            **authority_block,
        )
        return RunEnvelope(
            authority=authority,
            context=RunContext.model_validate(claims["run"]),
            sender=(
                RunSender.model_validate(claims["sender"])
                if claims.get("sender") is not None
                else None
            ),
            approved_by=(
                RunApproval.model_validate(claims["approved_by"])
                if claims.get("approved_by") is not None
                else None
            ),
        )
    except (ValidationError, TypeError, ValueError) as exc:
        raise InvalidRunClaims("run claims are not valid") from exc


def envelope_to_json(*, envelope: RunEnvelope) -> Dict[str, Any]:
    return {"v": ENVELOPE_VERSION, **envelope_to_claims(envelope=envelope)}


def envelope_from_json(*, data: Optional[Dict[str, Any]]) -> Optional[RunEnvelope]:
    """Reads a stored `run_envelope`. `None` for SQL NULL. Raises `InvalidRunClaims`
    for an unknown version or shape."""

    if data is None:
        return None
    if not isinstance(data, dict):
        raise InvalidRunClaims("stored run envelope is not valid")
    claims = dict(data)
    version = claims.pop("v", None)
    if version != ENVELOPE_VERSION:
        raise InvalidRunClaims("stored run envelope has an unknown version")
    envelope = envelope_from_claims(claims=claims)
    if envelope is None:
        raise InvalidRunClaims("stored run envelope has no principal")
    return envelope


def child_envelope(*, parent: RunEnvelope) -> RunEnvelope:
    """Same authority and sender; the child names its parent run."""

    return RunEnvelope(
        authority=parent.authority,
        context=RunContext(
            run_id=None,
            parent_run_id=parent.context.run_id,
            origin=RunOrigin.CHILD,
        ),
        sender=parent.sender,
    )


def is_person_principal(principal: Optional[PrincipalRef]) -> bool:
    """Whether a principal is a person: a human (a browser session, a personal key, or
    a run a person started). A service account, a legacy key (`api_key`) and an
    installation are not. The one test of "acts as a person" for the routes that
    manage identity, organizations and channel setup."""

    return principal is not None and principal.kind == PrincipalKind.HUMAN


def is_person_request(access: Optional[RequestAccess]) -> bool:
    """Whether the request is a person acting as themselves: a browser session of a
    human, or a personal key (it acts fully as its user; owner decision, 2026-12-02).
    A service key, a legacy key and every run credential, also one exchanged from a
    personal key, are not. The one rule of organization actions: organization writes,
    organization credentials and licenses."""

    return (
        access is not None
        and access.credential_kind
        in (RequestCredentialKind.BEARER_SESSION, RequestCredentialKind.API_KEY)
        and access.envelope is None
        and is_person_principal(access.principal)
        and access.principal.id == access.acting_user_id
    )


# The request credentials whose answer may approve: a browser session and every API key
# (personal or service). A service key is not a person, hence the name.
_ANSWERING_CREDENTIAL_KINDS = (
    RequestCredentialKind.BEARER_SESSION,
    RequestCredentialKind.API_KEY,
)


def approval_from_request(
    *,
    principal: PrincipalRef,
    credential_kind: Optional[RequestCredentialKind],
    user_id: Optional[UUID] = None,
    external_key: Optional[str] = None,
) -> RunApproval:
    """The only builder of `RunApproval`: who answered an interaction, and whether the
    answer came with a run credential.

    `credential_kind` is the credential of the answering request. A channel answer has
    no request: the channel inbox passes `None` with the installation as `principal`.
    Every other answer counts as a run credential unless it came with a browser session
    or an API key, so an answer whose credential is unknown is refused."""

    is_channel_answer = (
        credential_kind is None and principal.kind == PrincipalKind.INSTALLATION
    )
    return RunApproval(
        principal=principal,
        user_id=user_id,
        external_key=external_key,
        is_run_credential=(
            not is_channel_answer and credential_kind not in _ANSWERING_CREDENTIAL_KINDS
        ),
    )


def resumed_envelope(
    *,
    asked: RunEnvelope,
    run_id: Optional[str],
    approved_by: RunApproval,
) -> RunEnvelope:
    """The continuation of an approval keeps the asked run's authority, sender and
    origin, and records who approved."""

    return RunEnvelope(
        authority=asked.authority,
        context=asked.context.model_copy(update={"run_id": run_id}),
        sender=asked.sender,
        approved_by=approved_by,
    )


def stored_work_envelope(
    *,
    principal: PrincipalRef,
    organization_id: UUID,
    project_id: UUID,
    origin: RunOrigin,
    origin_id: str,
    created_by_id: Optional[UUID],
) -> RunEnvelope:
    """Triggers and evaluation runs. For an installation principal the row's
    `created_by_id` is the linked user whose role the run uses (today's acting user)."""

    return RunEnvelope(
        authority=RunAuthority(
            principal=principal,
            organization_id=organization_id,
            project_id=project_id,
            linked_user_id=(
                created_by_id if principal.kind == PrincipalKind.INSTALLATION else None
            ),
        ),
        context=RunContext(origin=origin, origin_id=origin_id),
    )


# -- agent-visible errors -----------------------------------------------------------

ACCESS_DENIED_NEXT_STEP = "Ask a project admin for access."

# Message and next step per denial reason, so a paused trigger or a refused run says
# what is wrong. Unknown reasons fall back to the general sentence.
_DENIAL_TEXT = {
    "parent_run_expired": (
        "The calling run's credential expired before the child turn started.",
        "Send the message from a new run.",
    ),
    "principal_inactive": (
        "Access denied: the API key, user or installation this runs as no longer "
        "exists or is inactive.",
        "Set it up again under an active user or API key.",
    ),
    "not_member": (
        "Access denied: the user this runs as is not a member of the project.",
        ACCESS_DENIED_NEXT_STEP,
    ),
    "missing_capability": (
        "Access denied: the role of the user this runs as does not allow this.",
        ACCESS_DENIED_NEXT_STEP,
    ),
    "restricted_by_authority": (
        "Access denied: the run's credential is not valid for this project.",
        "Start the run from the project it belongs to.",
    ),
}
_DENIAL_DEFAULT = (
    "Access denied: the run's principal cannot do this in the project.",
    ACCESS_DENIED_NEXT_STEP,
)


def access_denied_error(
    *,
    decision: Decision,
    principal_kind: PrincipalKind,
    project_id: UUID,
):
    from oss.src.core.tools.dtos import AgentError  # noqa: PLC0415 (import cycle)

    message, next_step = _DENIAL_TEXT.get(decision.reason.value, _DENIAL_DEFAULT)
    return AgentError(
        code="access_denied",
        message=message,
        retryable=False,
        next_step=next_step,
        details={
            "reason": decision.reason.value,
            "principal_kind": PrincipalKind(principal_kind).value,
            "project_id": str(project_id),
        },
    )


def missing_principal_error(*, next_step: str = "Start the run again."):
    from oss.src.core.tools.dtos import AgentError  # noqa: PLC0415 (import cycle)

    return AgentError(
        code="missing_principal",
        message="The run has no principal.",
        retryable=False,
        next_step=next_step,
    )


def missing_envelope_error(*, next_step: str = "Send the message again."):
    from oss.src.core.tools.dtos import AgentError  # noqa: PLC0415 (import cycle)

    return AgentError(
        code="missing_envelope",
        message="The queued work has no run envelope and was cancelled.",
        retryable=False,
        next_step=next_step,
    )
