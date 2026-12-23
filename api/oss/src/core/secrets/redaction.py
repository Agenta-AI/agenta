"""Redaction of vault secret values for user-facing responses.

No secret value is returned to an ordinary user, whatever ``write_only`` says on the row:
every outward route returns a public projection with ``value_status`` and, for a project
or personal row, a masked preview. Only trusted runtime callers (the ``secret-resolve``
grant) receive credential values, in that same public shape, and for them ``write_only``
is reported as stored. In-process readers (`VaultService` and below) are untouched: redaction happens
strictly at the response boundary.

WHAT counts as credential material inside a connection is not decided here: that
vocabulary lives in the SDK (``agenta.sdk.agents.connections.credentials``) and is
imported, so the extras the SDK resolver consumes as credentials and the extras this
module strips can never drift. The per-kind primary field below is this side's own,
because it covers kinds the SDK never resolves.
"""

from typing import Any, Dict, Optional, Tuple

from agenta.sdk.agents.connections.credentials import CREDENTIAL_EXTRAS_KEYS

from oss.src.core.secrets.dtos import (
    PublicSecretResponseDTO,
    SecretResponseDTO,
    SecretValueStatus,
)
from oss.src.core.secrets.enums import SecretKind, SecretOwnerKind


# EVERY credential-bearing field per secret kind, as (container attribute, field names).
# A list rather than one field per kind: a grant carries an access token AND a refresh
# token, and the refresh token is the longer-lived of the two, so naming only the field
# someone remembered returned the more valuable credential. Lives here rather than in the
# SDK classifier because it spans kinds the SDK never resolves — SSO providers, webhook
# signing secrets — and no SDK code reads it. The extras vocabulary beside it IS shared,
# and stays imported.
#
# The FIRST field of each kind is its primary value: the one `value_status` previews and
# the one the update path carries over. Order matters for that reason alone.
CREDENTIAL_FIELDS: Dict[str, Tuple[str, Tuple[str, ...]]] = {
    "provider_key": ("provider", ("key",)),
    "custom_provider": ("provider", ("key",)),
    "webhook_provider": ("provider", ("key",)),
    "sso_provider": ("provider", ("client_secret",)),
    "custom_secret": ("secret", ("content",)),
    "channel_secret": (
        "channel",
        (
            "bot_token",
            "signing_secret",
            "webhook_secret",
            "access_token",
            "app_secret",
            "client_secret",
        ),
    ),
    "oauth_provider": ("provider", ("client_secret",)),
    "oauth_grant": ("grant", ("access_token", "refresh_token")),
    "mcp_token": ("secret", ("content",)),
}


# The primary field per kind, derived so the two views cannot disagree. Read by the
# presence report (`apis/fastapi/providers/router.py`) and by the update carry-over
# (`core/secrets/services.py`), which both mean "the one value this kind is named for".
PRIMARY_CREDENTIAL_FIELDS: Dict[str, Tuple[str, str]] = {
    kind: (container, fields[0])
    for kind, (container, fields) in CREDENTIAL_FIELDS.items()
}


# Channels updates preserve omitted transport verification credentials.
SECONDARY_CREDENTIAL_FIELDS: Dict[str, Tuple[str, Tuple[str, ...]]] = {
    "channel_secret": ("channel", CREDENTIAL_FIELDS["channel_secret"][1][1:]),
}


# Free-form maps a settings container may carry. Both spellings are real: custom providers
# declare `extras`, SSO and OAuth providers declare `extra`. Reading only one of them is
# how a duplicated client secret survived redaction inside `extra["client_info"]`.
CREDENTIAL_MAP_FIELDS: Tuple[str, ...] = ("extras", "extra")


# The two ways to sign in to AWS Bedrock, by their extras keys. A row keeps one way: an
# update that brings one ways credential drops the other ways stored credential instead
# of carrying it over.
AWS_SIGN_IN_WAYS: Tuple[frozenset, ...] = (
    frozenset({"aws_bearer_token_bedrock", "AWS_BEARER_TOKEN_BEDROCK"}),
    frozenset(
        {
            "aws_access_key_id",
            "aws_secret_access_key",
            "aws_session_token",
            "AWS_ACCESS_KEY_ID",
            "AWS_SECRET_ACCESS_KEY",
            "AWS_SESSION_TOKEN",
        }
    ),
)
# A session token belongs to access keys, but alone it does not choose that way: a form
# can send a stored one back beside a new API key.
AWS_SESSION_TOKEN_KEYS = frozenset({"aws_session_token", "AWS_SESSION_TOKEN"})


# Credential fields that sit on the data object itself instead of inside a nested
# container. A subscription connection keeps both its harness login and its in-flight
# device attempt here, and neither may reach a browser: the login is the credential, and
# the attempt is the one-time handle that redeems it. Unlike the primary fields above,
# these are stripped whatever `write_only` says, because a subscription has no readable
# form of its credential at all.
DATA_CREDENTIAL_FIELDS: Dict[str, Tuple[str, ...]] = {
    "subscription_provider": ("login", "login_attempt"),
}


# Every secret kind states where its credential lives, in exactly ONE of the two maps
# above: a kind in neither is a kind nothing redacts. The maps stay separate because their
# shapes differ (a nested container and a field, against fields on the data object), and a
# kind in both would give one credential two locations that can disagree. Assert against
# this set rather than against either map alone.
CREDENTIAL_FIELD_KINDS: frozenset = frozenset(PRIMARY_CREDENTIAL_FIELDS) | frozenset(
    DATA_CREDENTIAL_FIELDS
)


def mask_secret_value(value: str) -> str:
    """A short, non-reversible display preview like ``sk-****9Qa``.

    Policy: values under 20 characters mask entirely; longer ones disclose at most 3+3
    characters and never more than 25% of the value (so a 20-character value shows 5).
    """
    if len(value) < 20:
        return "****"

    disclosed = min(6, len(value) // 4)
    prefix = disclosed - disclosed // 2
    suffix = disclosed // 2

    return f"{value[:prefix]}****{value[-suffix:]}"


def primary_credential_value(secret: SecretResponseDTO) -> Optional[Any]:
    """The kind's primary value field (key, client_secret, content, login), or None."""
    data_fields = DATA_CREDENTIAL_FIELDS.get(str(secret.kind.value))
    if data_fields:
        return getattr(secret.data, data_fields[0], None)

    container_name, field = PRIMARY_CREDENTIAL_FIELDS.get(
        str(secret.kind.value), (None, None)
    )
    if container_name is None:
        return None

    container = getattr(secret.data, container_name, None)
    return getattr(container, field, None) if container is not None else None


def credential_material(kind: str, data: Dict[str, Any]) -> Dict[str, Any]:
    """Every credential value in a secret's stored data (the JSON form), keyed by where
    it sits: the fields this module strips from a write-only response."""
    material = {
        field: data[field]
        for field in DATA_CREDENTIAL_FIELDS.get(kind, ())
        if data.get(field) not in (None, "")
    }
    container_name, fields = CREDENTIAL_FIELDS.get(kind, (None, ()))
    container = data.get(container_name) if container_name else None
    if not isinstance(container, dict):
        return material
    material.update(
        {
            field: container[field]
            for field in fields
            if container.get(field) not in (None, "")
        }
    )
    keys = frozenset(CREDENTIAL_EXTRAS_KEYS) | frozenset(fields)
    for attribute in CREDENTIAL_MAP_FIELDS:
        extras = container.get(attribute)
        if not isinstance(extras, dict):
            continue
        material.update(
            {
                f"{attribute}.{key}": extras[key]
                for key in keys
                if extras.get(key) not in (None, "")
            }
        )
    return material


def _credential_maps(container: Any) -> Tuple[Tuple[str, Dict[str, Any]], ...]:
    """The free-form maps present on this container, as (attribute, map) pairs."""
    found = []
    for attribute in CREDENTIAL_MAP_FIELDS:
        value = getattr(container, attribute, None)
        if isinstance(value, dict):
            found.append((attribute, value))
    return tuple(found)


def _without_credential_keys(value: Any, keys: frozenset) -> Any:
    """The same structure with every entry under a credential-named key removed.

    Walks nested maps and lists: a credential that reaches a browser is no safer for
    sitting one level down, and rows written before the dynamic-client-registration copy
    was dropped still hold a client secret nested under ``extra["client_info"]``.
    """
    if isinstance(value, dict):
        return {
            key: _without_credential_keys(nested, keys)
            for key, nested in value.items()
            if key not in keys
        }
    if isinstance(value, list):
        return [_without_credential_keys(item, keys) for item in value]
    return value


def _value_status(secret: SecretResponseDTO) -> SecretValueStatus:
    """Describe whether credential material exists without exposing it."""
    value = primary_credential_value(secret)
    container_name, field = PRIMARY_CREDENTIAL_FIELDS.get(
        str(secret.kind.value), (None, None)
    )
    container = getattr(secret.data, container_name, None) if container_name else None
    configured_keys = sorted(
        {
            extras_key
            for _, extras in _credential_maps(container)
            for extras_key in CREDENTIAL_EXTRAS_KEYS
            if extras.get(extras_key) not in (None, "")
        }
    )

    return SecretValueStatus(
        configured=value not in (None, "") or bool(configured_keys),
        configured_keys=configured_keys or None,
        preview=(
            mask_secret_value(value)
            if secret.write_only and isinstance(value, str) and value
            else None
        ),
    )


def _is_organization_row(secret: SecretResponseDTO) -> bool:
    return (
        secret.owner is not None and secret.owner.kind == SecretOwnerKind.ORGANIZATION
    )


def project_secret_response(
    secret: SecretResponseDTO,
    *,
    reveal_write_only: bool,
) -> PublicSecretResponseDTO:
    """Build the public response: values masked, or kept when `reveal_write_only` (the
    platform runtime).

    An organization row is never revealed, whatever `reveal_write_only` says, and has no
    preview: no HTTP response carries an organization value or a part of one (M5). The one
    exception is `organization_secret_for_runtime`."""
    return _projected(secret, reveal_write_only=reveal_write_only)


# The organization values that leave the API, to the run that named them: a subscription
# login, which the runner uses like a project login, and a custom secret, which the
# sandbox gets as a variable. Every other organization value stays in the API.
ORGANIZATION_RUNTIME_KINDS = frozenset(
    {SecretKind.SUBSCRIPTION_PROVIDER, SecretKind.CUSTOM_SECRET}
)


def organization_secret_for_runtime(
    secret: SecretResponseDTO,
) -> PublicSecretResponseDTO:
    """An organization subscription login or custom secret in plaintext, for the
    platform runtime only. The caller holds the `secret-resolve` grant (the run's own
    credential)."""
    if (
        not _is_organization_row(secret)
        or secret.kind not in ORGANIZATION_RUNTIME_KINDS
    ):
        raise ValueError("Only an organization login or custom secret is released.")
    return _projected(secret, reveal_write_only=True, release_organization_login=True)


def _projected(
    secret: SecretResponseDTO,
    *,
    reveal_write_only: bool,
    release_organization_login: bool = False,
) -> PublicSecretResponseDTO:
    organization_row = _is_organization_row(secret)
    if organization_row and not release_organization_login:
        reveal_write_only = False

    # A caller that may not see values gets every row as write-only, whatever the
    # creator chose: a response carries a masked preview and `value_status`, never the
    # value. The stored choice still reaches the platform runtime unchanged.
    if not reveal_write_only:
        secret = secret.model_copy(update={"write_only": True})

    public_data = secret.model_dump(mode="python", exclude={"management"})
    if secret.management is not None:
        public_data["management"] = {"policy": secret.management.policy}

    value_status = _value_status(secret)
    if organization_row:
        value_status = SecretValueStatus(
            configured=value_status.configured,
            configured_keys=value_status.configured_keys,
        )

    projected = PublicSecretResponseDTO.model_validate(
        {**public_data, "value_status": value_status}
    )

    if not reveal_write_only:
        for field in DATA_CREDENTIAL_FIELDS.get(str(projected.kind.value), ()):
            if hasattr(projected.data, field):
                setattr(projected.data, field, None)

    if reveal_write_only:
        return projected

    container_name, fields = CREDENTIAL_FIELDS.get(
        str(projected.kind.value), (None, ())
    )
    if container_name is None:
        return projected

    container = getattr(projected.data, container_name, None)
    if container is None:
        return projected

    for field in fields:
        if hasattr(container, field):
            setattr(container, field, None)

    # The kind's own credential names join the shared extras vocabulary, so a value copied
    # out of a named field into a free-form map is stripped under either spelling.
    credential_keys = frozenset(CREDENTIAL_EXTRAS_KEYS) | frozenset(fields)
    for attribute, extras in _credential_maps(container):
        setattr(container, attribute, _without_credential_keys(extras, credential_keys))

    return projected


def redact_secret_response(secret: SecretResponseDTO) -> PublicSecretResponseDTO:
    """Return the public response with every credential value stripped."""
    return project_secret_response(secret, reveal_write_only=False)


def organization_secret_response(secret: SecretResponseDTO) -> PublicSecretResponseDTO:
    """An organization row for its management routes: no value, no preview, with its
    availability and selected projects."""
    return project_secret_response(secret, reveal_write_only=False)


def organization_connection_response(
    secret: SecretResponseDTO,
) -> PublicSecretResponseDTO:
    """An organization row as a member of a project it is available to sees it: no value,
    no preview, and nothing about other projects (`availability` and
    `selected_project_ids` dropped)."""
    return project_secret_response(
        secret.model_copy(update={"availability": None, "selected_project_ids": None}),
        reveal_write_only=False,
    )
