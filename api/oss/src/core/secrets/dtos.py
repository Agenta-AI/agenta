from base64 import b64decode, b64encode
from re import sub
from typing import Annotated, Any, Dict, List, Literal, Optional, Union
from uuid import UUID

from agenta.sdk.utils.net import custom_provider_egress_allowed
from pydantic import (
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Discriminator,
    Field,
    PlainSerializer,
    Tag,
    field_validator,
    model_validator,
)

from oss.src.core.secrets.managed import (
    PublicSecretManagementDTO,
    SecretManagementDTO,
)

from oss.src.core.secrets.enums import (
    SecretAvailability,
    SecretKind,
    SecretOwnerKind,
    is_always_write_only,
    is_platform_kind,
    LLMEndpointProtocol,
    LLMStandardProviderKind,
    MCPStandardProviderKind,
    LLMCustomProviderKind,
    CustomSecretFormat,
    ChannelSecretKind,
    SubscriptionLoginState,
    SubscriptionProviderKind,
    SUBSCRIPTION_PROVIDER_HARNESSES,
    SUBSCRIPTION_PROVIDER_MODELS,
    SUBSCRIPTION_PROVIDER_MODEL_SNAPSHOTS,
)
from oss.src.core.shared.dtos import (
    Identifier,
    Header,
    Slug,
    LegacyLifecycleDTO,
)
from oss.src.core.webhooks.utils import validate_url_format_and_literal_ip


class SecretValueRequiredError(Exception):
    """Raised when an update changes a secret's kind, provider family or provider URL
    without a new value.

    Keep-on-omit is identity-local: carrying a stored credential across a kind or provider
    change would silently hand one provider's key to another.
    """

    def __init__(
        self,
        message: str = "Changing a secret's kind or provider requires a new "
        "credential value; the stored value is never carried across identities.",
    ):
        self.message = message
        super().__init__(message)


# The value-bearing fields below are optional at the structural level. Each role-specific
# payload decides whether omission is valid: create requires a value, update uses omission
# to mean "keep stored", and responses may be redacted.


def _single_line_credential(value: Optional[str]) -> Optional[str]:
    """Normalize a credential that has to survive being put in an HTTP header.

    Surrounding whitespace is stripped, because a key pasted from a terminal or a
    provider's console routinely arrives with a trailing newline and the person who
    pasted it cannot see it. An interior control character is refused: the value is not
    recoverable by guessing, and storing one produces a connection that fails on every
    call with an error nobody can act on.

    Refusing here is also what keeps the failure out of the caller's hands. h11 validates
    the header while the request is being built and its refusal quotes the bytes it
    rejected, so a credential with a stray newline used to come back to the caller inside
    a transport-error message (OR86). The relay no longer copies that text, and this stops
    the value being storable in the first place.

    The error names the field and never the value.
    """
    if value is None:
        return None
    stripped = value.strip()
    if any(ord(character) < 0x20 or ord(character) == 0x7F for character in stripped):
        raise ValueError(
            "credential contains a control character and cannot be sent in a request "
            "header; check for a stray newline or tab"
        )
    return stripped


class StandardProviderSettingsDTO(BaseModel):
    # A validation error on a credential field renders the rejected input by default, so
    # the value would travel on to whatever logs or reports the error. The rejection has
    # to name the field and nothing else (OR86).
    model_config = ConfigDict(hide_input_in_errors=True)

    key: Optional[str] = None

    _normalize_key = field_validator("key")(_single_line_credential)


class CustomModelSettingsDTO(BaseModel):
    slug: str
    extras: Optional[dict] = None


class StandardProviderDTO(BaseModel):
    model_config = ConfigDict(hide_input_in_errors=True)

    kind: LLMStandardProviderKind
    provider: StandardProviderSettingsDTO
    # A missing list means "use Agenta's default models"; an empty list is an explicit "none".
    models: Optional[List[CustomModelSettingsDTO]] = None
    # A missing list means "any harness Agenta supports"; a saved list narrows that set.
    harnesses: Optional[List[str]] = None


class MCPStandardProviderDTO(BaseModel):
    kind: MCPStandardProviderKind
    provider: StandardProviderSettingsDTO


class CustomProviderSettingsDTO(BaseModel):
    # The key and the extras hold credential values: a validation error must name the
    # field, never quote the input (see StandardProviderSettingsDTO).
    model_config = ConfigDict(hide_input_in_errors=True)

    url: Optional[str] = None
    version: Optional[str] = None
    key: Optional[str] = None
    extras: Optional[dict] = None


class CustomProviderDTO(BaseModel):
    model_config = ConfigDict(hide_input_in_errors=True)

    kind: LLMCustomProviderKind
    provider: CustomProviderSettingsDTO
    models: List[CustomModelSettingsDTO]
    harnesses: Optional[List[str]] = None
    # Not a credential: it describes the endpoint's wire shape, so it is never redacted.
    # None registers the endpoint as `openai`, because the row needs a concrete provider family.
    # It is not a declaration: the surfaces that offer harnesses infer an undeclared record instead.
    protocol: Optional[LLMEndpointProtocol] = None

    # fields will be filled at runtime
    provider_slug: Optional[str] = None
    model_keys: Optional[List[str]] = None


class SubscriptionLoginDTO(BaseModel):
    """A harness-format subscription credential, stored and returned verbatim.

    The shape is Pi's, not ours: extra keys are kept so a Pi version that adds a field
    round-trips through the vault without losing it.
    """

    model_config = ConfigDict(extra="allow")

    type: str = "oauth"
    access: Optional[str] = None
    refresh: Optional[str] = None
    # Epoch milliseconds, as Pi writes it. Two logins are ordered by this value.
    expires: Optional[int] = None
    accountId: Optional[str] = None  # noqa: N815 - Pi's own field name.


class SubscriptionLoginAttemptDTO(BaseModel):
    """The device login this connection waits on, kept on the row.

    The runner pod that runs the provider poll reports the outcome here, and every poll
    answers from this record, so neither the browser's poll nor the outcome depends on
    reaching that same pod again.
    """

    id: str
    expires_at: Optional[str] = None
    user_code: Optional[str] = None
    verification_uri: Optional[str] = None
    poll_after_ms: Optional[int] = None
    # `pending` until the runner reports `succeeded`, `failed`, or `expired`. A finished
    # state stays until the browser's next poll has read it.
    state: str = "pending"
    # The runner's short reason word for a failed or expired attempt.
    error: Optional[str] = None
    # The URL of the runner pod that runs the provider poll, so a cancel reaches it. None
    # when the runner reports no address of its own, and the cancel uses the Service URL.
    runner_address: Optional[str] = None
    # That pod's replica id. The cancel goes to `runner_address` only when the pod there
    # answers with this id, since a dead pod's IP can pass to another pod.
    runner_replica_id: Optional[str] = None


class SubscriptionProviderDTO(BaseModel):
    provider: SubscriptionProviderKind = SubscriptionProviderKind.CHATGPT
    # A missing list is filled with the provider default; an empty list is an explicit "none".
    harnesses: Optional[List[str]] = None
    models: Optional[List[str]] = None

    login: Optional[SubscriptionLoginDTO] = None
    # Bumps on every stored login change, including a refresh pushed back by a run.
    login_version: int = 0
    # Bumps only on a new device login, so a refresh keeps warm sessions.
    login_generation: int = 0
    login_state: SubscriptionLoginState = SubscriptionLoginState.PENDING_LOGIN
    login_error: Optional[str] = None
    login_attempt: Optional[SubscriptionLoginAttemptDTO] = None

    # fields will be filled at runtime
    provider_slug: Optional[str] = None
    model_keys: Optional[List[str]] = None


def subscription_provider_slug(name: Optional[str]) -> str:
    """The picker-facing slug for a subscription connection, derived from its name.

    Lowercased and hyphenated rather than taken verbatim like a custom provider's, because
    the model keys built from it are matched against the harness provider id, and the
    default name is "ChatGPT" while the key the contract fixes is `chatgpt/<model>`.
    """
    normalized = sub(r"[^a-z0-9]+", "-", (name or "").lower()).strip("-")
    return normalized or SubscriptionProviderKind.CHATGPT.value


class SSOProviderSettingsDTO(BaseModel):
    client_id: str
    client_secret: Optional[str] = None
    issuer_url: str
    scopes: List[str]
    extra: Dict[str, Any] = Field(default_factory=dict)


class SSOProviderDTO(BaseModel):
    provider: SSOProviderSettingsDTO


class WebhookProviderSettingsDTO(BaseModel):
    key: Optional[str] = None


class WebhookProviderDTO(BaseModel):
    provider: WebhookProviderSettingsDTO


class CustomSecretSettingsDTO(BaseModel):
    # A validation error on a credential field renders the rejected input by default, so
    # the value would travel on to whatever logs or reports the error. The rejection has
    # to name the field and nothing else (OR86).
    model_config = ConfigDict(hide_input_in_errors=True)

    format: CustomSecretFormat
    default_env_var: Optional[str] = None
    content: Optional[Union[str, Dict[str, Union[str, int, float, bool, None]]]] = None
    # text -> content is a str (stored verbatim); json -> a flat {str: primitive} map.


class CustomSecretDTO(BaseModel):
    secret: CustomSecretSettingsDTO


class ChannelSecretSettingsDTO(BaseModel):
    """Vault-stored credential fields only -- things a platform issued and we
    verify. A bridge's `delivery_url` is not a credential (it is our own
    address to call, not who is calling us) and does not belong here: it
    lives on `ChannelConnectionCreate.data`. Unknown keys passed here are
    silently dropped, so routing a non-credential field through this shape
    would vanish with no error."""

    bot_token: Optional[str] = None
    signing_secret: Optional[str] = None
    # Telegram sets this on the webhook and echoes it back on every update; the
    # ingress verifies against the hydrated value, so it must survive the vault
    # round trip rather than being dropped as an unknown key.
    webhook_secret: Optional[str] = None
    # WhatsApp: the system-user token that calls the Graph API, and the Meta
    # app secret every webhook is signed with (X-Hub-Signature-256).
    access_token: Optional[str] = None
    app_secret: Optional[str] = None
    # Teams and Linear: the app registration's client secret, used only to get
    # access tokens. Not an inbound signing secret like WhatsApp's `app_secret`.
    client_secret: Optional[str] = None


class ChannelSecretDTO(BaseModel):
    kind: ChannelSecretKind
    channel: ChannelSecretSettingsDTO


class OAuthProviderSettingsDTO(BaseModel):
    # A validation error on a credential field renders the rejected input by default, so
    # the value would travel on to whatever logs or reports the error. The rejection has
    # to name the field and nothing else (OR86).
    model_config = ConfigDict(hide_input_in_errors=True)

    client_id: str
    client_secret: Optional[str] = None

    _normalize_client_secret = field_validator("client_secret")(_single_line_credential)
    issuer_url: str
    scopes: List[str]
    extra: Dict[str, Any] = Field(default_factory=dict)


class OAuthProviderDTO(BaseModel):
    provider: OAuthProviderSettingsDTO


class OAuthGrantSettingsDTO(BaseModel):
    # A validation error on a credential field renders the rejected input by default, so
    # the value would travel on to whatever logs or reports the error. The rejection has
    # to name the field and nothing else (OR86).
    model_config = ConfigDict(hide_input_in_errors=True)

    server: str
    access_token: Optional[str] = None
    refresh_token: Optional[str] = None

    _normalize_tokens = field_validator("access_token", "refresh_token")(
        _single_line_credential
    )
    expires_at: Optional[int] = None
    scopes: List[str]
    # The authorization server that issued these tokens, recorded when the grant is
    # written. Not a credential and never redacted: it is the pin a renewal is checked
    # against, so that a resource which later names a different authorization server
    # cannot have the stored refresh token presented to it.
    issuer: Optional[str] = None
    # The connection these tokens authorize. A server URL is an address, and several
    # connections in one project can share one: two accounts at the same MCP server are
    # two connections, so the endpoint is what a grant belongs to. The row is addressed
    # by a slug derived from this id; the field records what the row is for, so a reader
    # or a migration does not have to reverse the slug to find out. Optional because
    # rows written before the key moved off the server URL do not carry it.
    endpoint_id: Optional[UUID] = None
    # The client registration these tokens were issued against, by vault slug. A renewal
    # must present the client the authorization server bound the grant to, and a
    # deployment can hold more than one registration at a single issuer once its public
    # address changes, so "the registration for this issuer" stopped being one answer.
    # Optional: a grant written before this carries none, and so does one from the
    # identity-document strategy, which persists no registration at all. Both fall back
    # to the issuer's registration, which is where they were already looking.
    client_registration_slug: Optional[str] = None
    # The client id these tokens were issued to. A grant from a client the person
    # registered by hand, or from the identity document, has no registration row to
    # name, so this is what keeps its renewal on the same client.
    client_id: Optional[str] = None
    # The account the grant signs in as, as the server named it at sign-in (an email or a
    # user name). A label for a person's own sign-in, shown to that person only; None
    # when the server gave no name.
    account_name: Optional[str] = None


class OAuthGrantDTO(BaseModel):
    grant: OAuthGrantSettingsDTO


SecretDataDTO = Union[
    StandardProviderDTO,
    MCPStandardProviderDTO,
    CustomProviderDTO,
    SSOProviderDTO,
    WebhookProviderDTO,
    CustomSecretDTO,
    ChannelSecretDTO,
    OAuthProviderDTO,
    OAuthGrantDTO,
    # Last on purpose: every field has a default, so this member would swallow another
    # kind's raw dict if it were tried first.
    SubscriptionProviderDTO,
]


def _validate_secret_data_based_on_kind(
    values: Dict[str, Any] | BaseModel,
    *,
    value_required: bool,
    check_provider_url: bool = True,
) -> Dict[str, Any]:
    if isinstance(values, BaseModel):
        values = values.model_dump(mode="python")

    kind = values.get("kind")
    if is_platform_kind(kind):
        raise ValueError("Platform secret kinds cannot be represented as secret DTOs")
    if isinstance(kind, SecretKind):
        kind = kind.value
    data = values.get("data", {})
    if isinstance(data, BaseModel):
        data = data.model_dump()
        values["data"] = data

    llm_standard_provider_kinds = {
        provider.value for provider in LLMStandardProviderKind
    }
    mcp_standard_provider_kinds = {
        provider.value for provider in MCPStandardProviderKind
    }
    custom_provider_kinds = {provider.value for provider in LLMCustomProviderKind}

    if kind == SecretKind.PROVIDER_KEY.value:
        if not isinstance(data, dict):
            raise ValueError(
                "The provided request secret dto is not a valid type for StandardProviderDTO"
            )
        provider = data.get("provider")
        if not isinstance(provider, dict) or (
            value_required and provider.get("key") in (None, "")
        ):
            raise ValueError(
                "The provided request secret dto is missing required fields for StandardProviderSettingsDTO"
            )
        # Accept the legacy provider slug on input, but persist the canonical value.
        if data.get("kind") == LLMStandardProviderKind.MISTRALAI.value:
            data["kind"] = LLMStandardProviderKind.MISTRAL.value
        provider_kind = data.get("kind")
        if provider_kind in llm_standard_provider_kinds:
            values["data"] = StandardProviderDTO.model_validate(data)
        elif provider_kind in mcp_standard_provider_kinds:
            values["data"] = MCPStandardProviderDTO.model_validate(data)
        else:
            raise ValueError(
                "The provided kind in data is not a valid LLM or MCP provider key enum"
            )

    elif kind == SecretKind.CUSTOM_PROVIDER.value:
        if not isinstance(data, dict):
            raise ValueError(
                "The provided request secret dto is not a valid type for CustomProviderDTO"
            )
        # Fix inconsistent API naming - Users might enter 'togetherai' but the API requires 'together_ai'
        # This ensures compatibility with LiteLLM which requires the provider in "together_ai" format
        if data.get("kind", "") == "togetherai":
            data["kind"] = "together_ai"

        if data.get("kind") not in custom_provider_kinds:
            raise ValueError(
                "The provided kind in data is not a valid CustomProviderKind enum"
            )

        provider_url = (data.get("provider") or {}).get("url")
        if check_provider_url and isinstance(provider_url, str) and provider_url:
            try:
                validate_url_format_and_literal_ip(
                    provider_url, allow_insecure=custom_provider_egress_allowed()
                )
            except ValueError as exc:
                raise ValueError(f"custom_provider.url is invalid: {exc}") from exc

        values["data"] = CustomProviderDTO.model_validate(data)
    elif kind == SecretKind.SSO_PROVIDER.value:
        if not isinstance(data, dict):
            raise ValueError(
                "The provided request secret dto is not a valid type for SSOProviderDTO"
            )
        provider = data.get("provider")
        if not isinstance(provider, dict):
            raise ValueError(
                "The provided request secret dto is missing required fields for SSOProviderSettingsDTO"
            )
        required_fields = {"client_id", "issuer_url", "scopes"}
        # `client_secret` is checked by VALUE, not by presence: a create carrying an
        # explicit null would otherwise store a credential-less SSO record, and a
        # value is optional only on the update path (omission means "keep the stored
        # one") and in redacted responses.
        if not required_fields.issubset(provider.keys()) or (
            value_required and provider.get("client_secret") in (None, "")
        ):
            raise ValueError(
                "The provided request secret dto is missing required fields for SSOProviderSettingsDTO"
            )
    elif kind == SecretKind.WEBHOOK_PROVIDER.value:
        if not isinstance(data, dict):
            raise ValueError(
                "The provided request secret dto is not a valid type for WebhookProviderDTO"
            )
        provider = data.get("provider")
        if not isinstance(provider, dict) or (
            value_required and provider.get("key") in (None, "")
        ):
            raise ValueError(
                "The provided request secret dto is missing required fields for WebhookProviderSettingsDTO"
            )
    elif kind in (SecretKind.CUSTOM_SECRET.value, SecretKind.MCP_TOKEN.value):
        # A person's MCP token has the custom secret shape.
        if not isinstance(data, dict):
            raise ValueError(
                "The provided request secret dto is not a valid type for CustomSecretDTO"
            )
        secret = data.get("secret")
        if (
            not isinstance(secret, dict)
            or "format" not in secret
            or (value_required and secret.get("content") is None)
        ):
            raise ValueError(
                "The provided request secret dto requires data.secret.{format, content} for CustomSecretDTO"
            )
        fmt, content = secret["format"], secret.get("content")
        if content is None:
            pass  # Value-less shape allowed when VALUE_REQUIRED is off; nothing to type-check.
        elif fmt == CustomSecretFormat.TEXT.value:
            if not isinstance(content, str):
                raise ValueError("A text custom_secret requires a string content")
            # Stored verbatim; do NOT re-serialize a JSON-looking string.
        elif fmt == CustomSecretFormat.JSON.value:
            if not isinstance(content, dict):
                raise ValueError("A json custom_secret requires an object content")
            for v in content.values():
                if isinstance(v, (dict, list)):
                    raise ValueError(
                        "A json custom_secret must be flat: values cannot be objects or arrays"
                    )
        else:
            raise ValueError("A custom_secret format must be 'text' or 'json'")
    elif kind == SecretKind.CHANNEL_SECRET.value:
        if not isinstance(data, dict):
            raise ValueError(
                "The provided request secret dto is not a valid type for ChannelSecretDTO"
            )
        channel_secret_kinds = {member.value for member in ChannelSecretKind}
        if data.get("kind") not in channel_secret_kinds:
            raise ValueError(
                "The provided kind in data is not a valid ChannelSecretKind enum"
            )
        channel = data.get("channel")
        if not isinstance(channel, dict):
            raise ValueError(
                "The provided request secret dto is missing required fields for ChannelSecretSettingsDTO"
            )
    elif kind == SecretKind.SUBSCRIPTION_PROVIDER.value:
        if not isinstance(data, dict):
            raise ValueError(
                "The provided request secret dto is not a valid type for SubscriptionProviderDTO"
            )

        provider = data.get("provider") or SubscriptionProviderKind.CHATGPT.value
        if isinstance(provider, SubscriptionProviderKind):
            provider = provider.value
        if provider not in {member.value for member in SubscriptionProviderKind}:
            raise ValueError(
                "The provided provider in data is not a valid SubscriptionProviderKind enum"
            )
        data["provider"] = provider

        provider_kind = SubscriptionProviderKind(provider)
        # A subscription carries no value on create: the login arrives later through the
        # device login routes, so `value_required` adds nothing to check here.
        #
        # Defaults are NOT written into the row. A None list means "follow the current
        # provider defaults" and is resolved on the response DTO, so a catalog update
        # reaches every connection that never narrowed its list. A list that matches a
        # default snapshot — this release's, an older one, or a default-filled read
        # written back — is normalized to None for the same reason: rows created while
        # the create path snapshotted the defaults would otherwise stay pinned to the
        # lineup of their creation day. An explicit empty list stays an explicit "none".
        # Validate first, so a malformed list is refused as a validation error.
        subscription = SubscriptionProviderDTO.model_validate(data)
        if subscription.models is not None and (
            set(subscription.models) == set(SUBSCRIPTION_PROVIDER_MODELS[provider_kind])
            or set(subscription.models)
            in SUBSCRIPTION_PROVIDER_MODEL_SNAPSHOTS.get(provider_kind, ())
        ):
            subscription.models = None
        if subscription.harnesses is not None and set(subscription.harnesses) == set(
            SUBSCRIPTION_PROVIDER_HARNESSES[provider_kind]
        ):
            subscription.harnesses = None

        values["data"] = subscription
    elif kind == SecretKind.OAUTH_PROVIDER.value:
        if not isinstance(data, dict):
            raise ValueError(
                "The provided request secret dto is not a valid type for OAuthProviderDTO"
            )
        provider = data.get("provider")
        required_fields = {"client_id", "issuer_url", "scopes"}
        if not isinstance(provider, dict) or not required_fields.issubset(provider):
            raise ValueError(
                "The provided request secret dto is missing required fields for OAuthProviderSettingsDTO"
            )
        values["data"] = OAuthProviderDTO.model_validate(data)
    elif kind == SecretKind.OAUTH_GRANT.value:
        if not isinstance(data, dict):
            raise ValueError(
                "The provided request secret dto is not a valid type for OAuthGrantDTO"
            )
        grant = data.get("grant")
        required_fields = {"server", "scopes"}
        if (
            not isinstance(grant, dict)
            or not required_fields.issubset(grant)
            or (value_required and grant.get("access_token") in (None, ""))
        ):
            raise ValueError(
                "The provided request secret dto is missing required fields for OAuthGrantSettingsDTO"
            )
        values["data"] = OAuthGrantDTO.model_validate(data)
    else:
        raise ValueError("The provided kind is not a valid SecretKind enum")

    return values


class SecretDTO(BaseModel):
    """Create-time secret payload. Required credential fields must be present."""

    model_config = ConfigDict(hide_input_in_errors=True)

    kind: SecretKind
    data: SecretDataDTO

    @model_validator(mode="before")
    @classmethod
    def validate_secret_data_based_on_kind(cls, values: Dict[str, Any]):
        return _validate_secret_data_based_on_kind(values, value_required=True)


class CreateSecretDTO(Slug, BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    header: Header
    secret: SecretDTO
    write_only: bool = True
    # `organization` creates a connection of the request's organization, which every
    # project can use, or (in EE with RBAC) only the listed projects. `user` creates the
    # caller's own custom secret in the request's organization.
    scope: Literal["project", "organization", "user"] = "project"
    availability: Optional[SecretAvailability] = None
    project_ids: Optional[List[UUID]] = None

    @model_validator(mode="after")
    def projects_only_for_organization_scope(self):
        if self.scope != "organization" and (
            self.availability is not None or self.project_ids is not None
        ):
            raise ValueError("availability and project_ids need scope organization")
        return self

    @model_validator(mode="after")
    def force_write_only_on_unreadable_kinds(self):
        # Not a rejection: the field is optional and an old client sends nothing, so refusing
        # `False` outright would fail requests that never meant to ask for a readable grant.
        # The server decides instead, which is the only reading that cannot be bypassed.
        if is_always_write_only(self.secret.kind):
            self.write_only = True
        return self

    @model_validator(mode="before")
    def ensure_header_exists(cls, values):
        # Only a provider_key, or an organization's subscription login, may arrive
        # header-less: each is named after its provider on create. Every other kind is
        # addressed by its name.
        secret = values.get("secret")
        kind = (
            secret.get("kind")
            if isinstance(secret, dict)
            else getattr(secret, "kind", None)
        )
        if isinstance(kind, SecretKind):
            kind = kind.value
        if kind == SecretKind.PROVIDER_KEY.value:
            return values
        if (
            kind == SecretKind.SUBSCRIPTION_PROVIDER.value
            and values.get("scope") == "organization"
        ):
            return values

        header = values.get("header")
        if isinstance(header, BaseModel):
            header = header.model_dump()
        if not isinstance(header, dict) or not any(header.values()):
            raise ValueError("Header cannot be empty.")

        return values

    @model_validator(mode="before")
    def ensure_payload_is_not_empty(cls, values):
        if not values.get("header") and not values.get("secret"):
            raise ValueError(
                "Payload cannot be empty. Both 'header' and 'secret' must be provided."
            )
        return values

    @model_validator(mode="before")
    def update_provider_slug_with_header_name(cls, values):
        header = values.get("header")
        secret = values.get("secret")
        if header and isinstance(header, dict) and "name" in header:
            if (
                isinstance(secret, dict)
                and secret.get("kind") == SecretKind.CUSTOM_PROVIDER.value
            ):
                secret["data"].update({"provider_slug": header["name"]})
            elif (
                isinstance(secret, dict)
                and secret.get("kind") == SecretKind.SUBSCRIPTION_PROVIDER.value
                and isinstance(secret.get("data"), dict)
            ):
                secret["data"].update(
                    {"provider_slug": subscription_provider_slug(header["name"])}
                )
        return values


class UpdateSecretPayloadDTO(BaseModel):
    """Update-time payload. Omitted credential fields keep their stored values."""

    model_config = ConfigDict(hide_input_in_errors=True)

    kind: SecretKind
    data: SecretDataDTO

    @model_validator(mode="before")
    @classmethod
    def validate_secret_data_based_on_kind(cls, values: Dict[str, Any]):
        return _validate_secret_data_based_on_kind(values, value_required=False)


class UpdateSecretDTO(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    header: Optional[Header] = None
    secret: Optional[UpdateSecretPayloadDTO] = None

    @model_validator(mode="before")
    @classmethod
    def reject_write_only_updates(cls, values):
        if isinstance(values, dict) and "write_only" in values:
            raise ValueError(
                "write_only is selected when a secret is created and cannot be updated"
            )
        return values

    @model_validator(mode="before")
    def update_provider_slug_with_header_name(cls, values):
        header = values.get("header")
        secret = values.get("secret")
        if header and isinstance(header, dict) and "name" in header:
            if (
                isinstance(secret, dict)
                and secret.get("kind") == SecretKind.CUSTOM_PROVIDER.value
            ):
                secret["data"].update({"provider_slug": header["name"]})
            elif (
                isinstance(secret, dict)
                and secret.get("kind") == SecretKind.SUBSCRIPTION_PROVIDER.value
                and isinstance(secret.get("data"), dict)
            ):
                secret["data"].update(
                    {"provider_slug": subscription_provider_slug(header["name"])}
                )
        return values


class SecretValueStatus(BaseModel):
    configured: bool
    preview: Optional[str] = None
    # The names of the credential extras keys that hold a value, never the values. A form
    # reads them to open on the way a write-only row was saved with (Bedrock: API key or
    # access keys).
    configured_keys: Optional[List[str]] = None


class SecretOwner(BaseModel):
    """Who owns a stored secret.

    A frozen pydantic model rather than a dataclass, because it rides inside cached and
    serialized DTOs. Storage keeps the typed columns; the DAO maps `kind` to the columns.
    A user owner is a person inside one organization, so it also names the organization.
    """

    model_config = ConfigDict(frozen=True)

    kind: SecretOwnerKind
    id: UUID
    # A user owner only: the organization the person's row belongs to.
    organization_id: Optional[UUID] = None

    @classmethod
    def for_user(cls, *, organization_id: UUID, user_id: UUID) -> "SecretOwner":
        return cls(
            kind=SecretOwnerKind.USER, id=user_id, organization_id=organization_id
        )

    @model_validator(mode="after")
    def _user_owner_names_its_organization(self) -> "SecretOwner":
        if (self.kind == SecretOwnerKind.USER) != (self.organization_id is not None):
            raise ValueError(
                "a user owner, and only a user owner, names its organization"
            )
        return self


class _SecretResponseBaseDTO(Identifier, Slug, BaseModel):
    # A cached entry or a stored row that fails validation is logged by the cache helpers;
    # the error must name fields, never values.
    model_config = ConfigDict(hide_input_in_errors=True)

    kind: SecretKind
    data: SecretDataDTO
    header: Header
    lifecycle: Optional[LegacyLifecycleDTO] = None

    write_only: bool = False

    # Set by every DAO mapping. Optional so an entry cached by an older pod still reads.
    owner: Optional[SecretOwner] = None
    # Organization rows only.
    availability: Optional[SecretAvailability] = None
    # Organization rows limited to selected projects, on management responses only. Never
    # in a cache entry and never in what a project member sees.
    selected_project_ids: Optional[List[UUID]] = None

    @model_validator(mode="before")
    @classmethod
    def validate_secret_data_based_on_kind(cls, values: Dict[str, Any]):
        # The address check runs on writes and at each use. A row saved under another
        # AGENTA_INSECURE_EGRESS_ALLOWED value must still be listed and deleted.
        return _validate_secret_data_based_on_kind(
            values, value_required=False, check_provider_url=False
        )

    @model_validator(mode="after")
    def force_write_only_on_unreadable_kinds(self):
        # THE FAIL-CLOSED DEFAULT. `write_only` rides inside the encrypted JSON, and a row
        # written before the mark existed, or one created with an explicit `False`, reads back
        # as `False` and would be returned unredacted to anyone holding only VIEW_SECRET.
        # Deciding it from the KIND here means no stored row can be readable when it should
        # not be, which is why the fix needs no data migration. Every construction path runs
        # through this model, the cache rehydration included.
        if is_always_write_only(self.kind):
            self.write_only = True
        return self

    @model_validator(mode="after")
    def force_write_only_on_organization_rows(self):
        # Fail closed, the same way as the kind rule above, and on cache rehydration too:
        # an organization credential is never readable back, whatever the stored mark says.
        if self.owner is not None and self.owner.kind == SecretOwnerKind.ORGANIZATION:
            self.write_only = True
        return self

    @model_validator(mode="after")
    def build_up_model_keys(self):
        if self.kind == SecretKind.SUBSCRIPTION_PROVIDER:
            provider_kind = SubscriptionProviderKind(self.data.provider)  # type: ignore[union-attr]
            # Resolved here rather than persisted: a row that never narrowed its lists
            # (stored None) follows whatever the current defaults are, so every reader —
            # the picker, the SDK, the registrar — sees today's lineup without a data
            # migration. The write path normalizes default snapshots back to None.
            if self.data.models is None:  # type: ignore[union-attr]
                self.data.models = list(  # type: ignore[union-attr]
                    SUBSCRIPTION_PROVIDER_MODELS[provider_kind]
                )
            if self.data.harnesses is None:  # type: ignore[union-attr]
                self.data.harnesses = list(  # type: ignore[union-attr]
                    SUBSCRIPTION_PROVIDER_HARNESSES[provider_kind]
                )
            provider_slug = self.data.provider_slug or self.data.provider.value  # type: ignore[union-attr]
            self.data.provider_slug = provider_slug  # type: ignore[union-attr]
            self.data.model_keys = [  # type: ignore[union-attr]
                f"{provider_slug}/{model}"
                for model in (self.data.models or [])  # type: ignore[union-attr]
            ]
            return self

        if self.kind == SecretKind.CUSTOM_PROVIDER:
            self.data.model_keys = [  # type: ignore[union-attr]
                f"{self.data.provider_slug}/{self.data.kind.value}/{model.slug}"  # type: ignore[union-attr]
                for model in self.data.models  # type: ignore[union-attr]
            ]
        return self


class SecretResponseDTO(_SecretResponseBaseDTO):
    """Trusted internal representation. Credential material remains available."""

    management: Optional[SecretManagementDTO] = None
    # The user who typed the stored credential value, or None when nobody alone did (a
    # row written before this field, a value written by the platform, or an update that
    # kept part of an earlier value). Never in a response. See `may_send_secret_to`.
    value_set_by: Optional[UUID] = None


class PublicSecretResponseDTO(_SecretResponseBaseDTO):
    """Caller-facing representation after grant-aware value projection."""

    management: Optional[PublicSecretManagementDTO] = None
    value_status: SecretValueStatus


# Encrypted bytes. The cache holds JSON, so they are base64 text there.
_EncryptedBytes = Annotated[
    bytes,
    BeforeValidator(
        lambda value: (
            b64decode(value, validate=True) if isinstance(value, str) else value
        )
    ),
    PlainSerializer(lambda value: b64encode(value).decode(), when_used="json"),
]


class WrappedDataKey(BaseModel):
    """A row of `secret_data_keys`: the data key of one organization, encrypted with the
    master key that `master_key_name` names."""

    model_config = ConfigDict(frozen=True, hide_input_in_errors=True)

    id: UUID
    organization_id: UUID
    wrapped_key: _EncryptedBytes
    master_key_name: str


class SealedSecretDTO(BaseModel):
    """A stored secret whose value is still encrypted. It names no owner: whoever opens it
    says which owner the request is for."""

    model_config = ConfigDict(hide_input_in_errors=True)

    id: UUID
    slug: Optional[str] = None
    kind: SecretKind
    name: Optional[str] = None
    description: Optional[str] = None
    created_at: str
    updated_at: str
    availability: SecretAvailability
    sealed: _EncryptedBytes


def _cached_secret_format(value: Any) -> str:
    if isinstance(value, dict):
        return "sealed" if "sealed" in value else "plain"
    return "sealed" if isinstance(value, SealedSecretDTO) else "plain"


_CachedSecret = Annotated[
    Union[
        Annotated[SealedSecretDTO, Tag("sealed")],
        Annotated[SecretResponseDTO, Tag("plain")],
    ],
    Discriminator(_cached_secret_format),
]


class CachedEffectiveSecrets(BaseModel):
    """The cache value of one project's credentials (`effective_secrets`).

    `project_id` is the FULL project id: a read whose id differs is a miss. `secrets` are
    the project's own rows. `organization` are the shareable organization rows AVAILABLE to
    this project (availability is applied in SQL), so the entry never names another
    project.

    A row in the new format stays encrypted here, with `data_key` as its wrapped data key.
    A row in the old format is plain until it moves. `EffectiveSecrets` is the opened form.
    """

    model_config = ConfigDict(hide_input_in_errors=True)

    project_id: UUID
    # The project row's organization; None when the project was not found.
    organization_id: Optional[UUID] = None
    secrets: List[_CachedSecret] = []
    organization: List[_CachedSecret] = []
    # Set when at least one row is encrypted with it.
    data_key: Optional[WrappedDataKey] = None


class EffectiveSecrets(BaseModel):
    """One project's credentials with every value open, for one request. Never cached. An
    agent uses an organization row only when it names it by scope and slug."""

    model_config = ConfigDict(hide_input_in_errors=True)

    project_id: UUID
    organization_id: Optional[UUID] = None
    secrets: List[SecretResponseDTO] = []
    organization: List[SecretResponseDTO] = []
