"""Where an endpoint may send a stored secret.

An endpoint row names a vault secret (`secret_id`, or an OAuth app's `client_secret_id`)
and the address the gateway sends it to (`base_url`). Whoever writes that pair chooses
where the value goes, so a new pair is accepted only from a caller who could know the
value already (`may_send_secret_to`). A pair the row already holds is not new: saving a
connection again, or renaming it, needs nothing.

The row records who approved each pair (`GatewaySecretBinding`). The gateway checks the
approver again when it sends, so a value that someone else types later is not sent to an
address the approver chose for the earlier value.
"""

import hashlib
import hmac
import json
from typing import Iterable, Mapping, Optional, Tuple
from uuid import UUID

from oss.src.core.gateways.dtos import GatewaySecretBinding, GatewaySecretBindings
from oss.src.core.gateways.policy.interfaces import SecretsResolverInterface
from oss.src.core.gateways.policy.dtos import BoundSecretDestination, BoundSecretRef
from oss.src.core.gateways.policy.types import SecretInvalidError, SecretNotFoundError
from oss.src.core.gateways.types import GatewaysError
from oss.src.core.secrets.dtos import SecretResponseDTO
from oss.src.core.secrets.redaction import credential_material
from oss.src.core.secrets.services import may_send_secret_to, provider_url_changed
from oss.src.utils.context import AuthScope
from oss.src.utils.env import env
from oss.src.utils.logging import get_module_logger


log = get_module_logger(__name__)

SecretDestination = Tuple[Optional[UUID], Optional[str]]
# A pair a saved row holds, with its binding; None is a row saved before bindings.
KeptDestination = Tuple[Optional[UUID], Optional[str], Optional[GatewaySecretBinding]]


class SecretDestinationError(GatewaysError):
    """A caller asked to send a stored secret to an address it was not saved with."""

    def __init__(self) -> None:
        super().__init__(
            "This saved secret is only sent to the address it was saved with. To use "
            "it with this address, enter the key again as a new secret."
        )


def kept_destinations(
    pairs: Iterable[SecretDestination],
    bindings: Optional[Mapping[UUID, GatewaySecretBinding]],
) -> list:
    """A saved row's pairs, each with the binding the row records for its secret."""
    return [
        (secret_id, url, (bindings or {}).get(secret_id))
        for secret_id, url in pairs
        if secret_id is not None
    ]


def value_fingerprint(secret: SecretResponseDTO) -> str:
    """A keyed fingerprint of the secret's credential value. It changes whenever the value
    does, and cannot be reversed without the server key."""
    kind = getattr(secret.kind, "value", secret.kind)
    data = secret.data.model_dump(mode="json", exclude_none=True)
    material = json.dumps(credential_material(kind, data), sort_keys=True)
    return hmac.new(
        f"gateway-secret-binding:{env.agenta.crypt_key}".encode(),
        f"{secret.id}:{material}".encode(),
        hashlib.sha256,
    ).hexdigest()


def binding_allows(
    secret: SecretResponseDTO,
    *,
    url: Optional[str],
    by: Optional[UUID],
    value_id: Optional[str],
) -> bool:
    """Whether a saved binding still lets the gateway send `secret` to `url`: its approver
    typed the current value, or `url` is the secret's saved address, or the secret
    is readable and its value is the same as when the binding was saved."""
    if may_send_secret_to(secret, url=url, user_id=by, can_view_secrets=False):
        return True
    return (
        not secret.write_only
        and value_id is not None
        and hmac.compare_digest(value_fingerprint(secret), value_id)
    )


SECRET_REBIND_DETAIL = (
    "the saved secret has a new value since this connection was saved; save the "
    "connection again with the key"
)


def check_bound_destination(
    secret: SecretResponseDTO,
    destination: Optional[BoundSecretDestination],
    *,
    target: str,
    project_id: Optional[UUID] = None,
    organization_id: Optional[UUID] = None,
    endpoint_id: Optional[UUID] = None,
) -> None:
    """Refuse to send `secret` for a saved row whose approver may no longer send it.
    Raises `SecretInvalidError`; a row without a binding is sent as before."""
    if destination is None or binding_allows(
        secret, url=destination.url, by=destination.by, value_id=destination.value_id
    ):
        return
    log.warning(
        "[gateways] refused: a saved secret changed since its connection was saved",
        secret_id=str(secret.id),
        approved_by=str(destination.by) if destination.by else None,
        rule="secret_destination_at_send",
        project_id=str(project_id) if project_id else None,
        organization_id=str(organization_id) if organization_id else None,
        endpoint_id=str(endpoint_id) if endpoint_id else None,
    )
    raise SecretInvalidError(target=target, detail=SECRET_REBIND_DETAIL)


def bound_destination(
    *,
    secret_id: Optional[UUID],
    url: Optional[str],
    bindings: Optional[Mapping[UUID, GatewaySecretBinding]],
) -> Optional[BoundSecretDestination]:
    """The check the resolver runs when it sends `secret_id` to `url` for a saved row."""
    binding = (bindings or {}).get(secret_id) if secret_id is not None else None
    if binding is None:
        return None
    return BoundSecretDestination(url=url, by=binding.by, value_id=binding.value_id)


async def check_secret_destinations(
    *,
    resolver: SecretsResolverInterface,
    scope: AuthScope,
    can_view_secrets: bool,
    wanted: Iterable[SecretDestination],
    kept: Iterable[KeptDestination] = (),
    verify_kept: bool = False,
) -> GatewaySecretBindings:
    """Refuse a (secret, address) pair in `wanted` that the caller may not send, unless
    `kept` holds it. Raises `SecretDestinationError`.

    Returns the binding to store for each wanted secret: the caller when the caller may
    send it, else the binding of the kept pair (a row saved before bindings keeps none).
    With `verify_kept`, a kept pair counts only while its approver may still send it.
    """
    kept = list(kept)
    bindings: GatewaySecretBindings = {}
    for secret_id, url in wanted:
        if secret_id is None:
            continue
        holders = [
            binding
            for kept_id, kept_url, binding in kept
            if secret_id == kept_id and not provider_url_changed(kept_url, url)
        ]
        try:
            resolved = await resolver.resolve(
                scope=scope, ref=BoundSecretRef(secret_id=secret_id)
            )
        except (SecretNotFoundError, SecretInvalidError):
            if not holders:
                raise
            resolved = None
        if resolved is not None and may_send_secret_to(
            resolved.secret,
            url=url,
            user_id=scope.user_id,
            can_view_secrets=can_view_secrets,
        ):
            bindings[secret_id] = GatewaySecretBinding(
                by=scope.user_id,
                # Read only for a readable secret (`binding_allows`).
                value_id=(
                    None
                    if resolved.secret.write_only
                    else value_fingerprint(resolved.secret)
                ),
            )
            continue
        if holders and not verify_kept:
            stored = next((binding for binding in holders if binding), None)
            if stored is not None:
                bindings[secret_id] = stored
            continue
        if holders and resolved is not None:
            if any(
                binding is None
                or binding_allows(
                    resolved.secret,
                    url=url,
                    by=binding.by,
                    value_id=binding.value_id,
                )
                for binding in holders
            ):
                continue
        log.warning(
            "[gateways] refused: a saved secret to a new address",
            secret_id=str(secret_id),
            project_id=str(scope.project_id),
            organization_id=str(scope.organization_id),
            user_id=str(scope.user_id),
            rule="secret_destination",
        )
        raise SecretDestinationError()
    return bindings
