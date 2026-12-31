"""The audit lines of the API key deletes: the actions that revoke all API keys of a user
or an organization, and a refused delete of a key or of a scope with keys.

One line per revoke action, also when the action is refused: who asked, with which credential,
from which address, and the outcome. The field names follow the per-request access line.
"""

from typing import Optional

from fastapi import Request
from supertokens_python.framework.fastapi.fastapi_request import FastApiRequest

from oss.src.middlewares.access_log import credential_fields
from oss.src.utils.client_ip import get_client_ip
from oss.src.utils.logging import get_module_logger

log = get_module_logger(__name__)


def _caller_fields(request: Request) -> dict:
    """Who asked, under the field names and values of the access line."""

    state = request.state
    principal = getattr(state, "principal", None)
    credential_kind, credential_id = credential_fields(request.scope.get("state") or {})
    client = request.client
    return {
        "user_id": getattr(state, "user_id", None),
        "credential_kind": credential_kind,
        "credential_id": credential_id,
        "principal_kind": getattr(getattr(principal, "kind", None), "value", None),
        "client_ip": get_client_ip(FastApiRequest(request)),
        "peer_ip": client.host if client else None,
    }


def log_api_keys_revoked(
    request: Request,
    *,
    owner_kind: str,
    revoked_count: int,
    organization_id: Optional[str] = None,
) -> None:
    """`owner_kind` is `user` or `organization`."""

    log.info(
        "[access] api keys revoked",
        owner_kind=owner_kind,
        organization_id=organization_id,
        revoked_count=revoked_count,
        **_caller_fields(request),
    )


def log_api_keys_revoke_refused(
    request: Request,
    *,
    owner_kind: str,
    refusal: str,
    organization_id: Optional[str] = None,
) -> None:
    """`refusal` is `not_a_person` (a service key, a legacy key or a run credential),
    `not_the_owner`, or `cache_unavailable` (nothing was deleted)."""

    log.warning(
        "[access] api keys revoke refused",
        owner_kind=owner_kind,
        organization_id=organization_id,
        refusal=refusal,
        **_caller_fields(request),
    )


def log_api_key_delete_refused(
    request: Optional[Request],
    *,
    target_kind: str,
    target_id: Optional[str],
    refusal: str = "cache_unavailable",
    project_id: Optional[str] = None,
    target_ids: Optional[dict] = None,
) -> None:
    """A delete of keys that deleted nothing. `target_kind` is `api_key` (an id),
    `api_key_prefix_ref` (a keyed hash of the prefix), `service_account`, `project`,
    `organization`, `user` or `accounts` (an admin batch: no `target_id`, its targets in
    `target_ids`). `refusal` is `cache_unavailable`."""

    log.warning(
        "[access] api key delete refused",
        target_kind=target_kind,
        target_id=target_id,
        target_ids=target_ids,
        project_id=project_id,
        refusal=refusal,
        **(_caller_fields(request) if request is not None else {}),
    )
