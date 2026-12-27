"""Domain exceptions for the vault, raised by the core layer and mapped at the router."""

from uuid import UUID


class SecretsError(Exception):
    """Base class for vault domain failures."""

    def __init__(self, message: str):
        self.message = message
        super().__init__(message)


class SecretSlugConflict(SecretsError):
    """A secret already exists at this project and slug.

    The unique index `uq_secrets_project_id_slug` is what decides; this type is how that
    decision reaches a caller that addressed the row by a slug it derives rather than
    stores (the MCP OAuth grant and client registration, keyed by `uuid5` of the server
    URL). Such a caller responds by reading the winner and updating it, so the race
    resolves without either side locking in Python.
    """

    def __init__(self, *, slug: str):
        self.slug = slug
        super().__init__(
            f"A secret already exists with the slug {slug}. Choose another slug."
        )


class SubscriptionSecretNotFound(SecretsError):
    """The addressed secret does not exist, or is not a subscription connection."""

    def __init__(
        self,
        message: str = "Subscription connection not found.",
    ):
        super().__init__(message)


class SubscriptionLoginAttemptNotFound(SecretsError):
    """The addressed login attempt is not the one this connection is waiting on.

    An attempt id is only ever polled through the connection that started it. That binding
    is what stops one project from reading another project's device login.
    """

    def __init__(
        self,
        message: str = "Login attempt not found. Start a new sign-in.",
    ):
        super().__init__(message)


class SubscriptionLoginRunnerNotConfigured(SecretsError):
    """This deployment has no agent runner, so no device login can run."""

    def __init__(
        self,
        message: str = (
            "Subscription sign-in needs an agent runner. Set AGENTA_RUNNER_INTERNAL_URL "
            "and AGENTA_RUNNER_TOKEN on the API."
        ),
    ):
        super().__init__(message)


class SubscriptionLoginRunnerUnavailable(SecretsError):
    """The agent runner did not answer, or answered with an error."""

    def __init__(
        self,
        message: str = "The agent runner is not reachable. Try the sign-in again.",
    ):
        super().__init__(message)


class ServerOwnedFieldNotWritable(SecretsError):
    """A create or update stated a field only the subscription login routes may set.

    Preservation on omission keeps a rename from resetting the sign-in state. It is not a
    write guard: an explicit value still reached the row and could rewind the generation
    or the state past the ordering rules.
    """

    def __init__(self, *, fields):
        self.fields = list(fields)
        listed = ", ".join(self.fields)
        super().__init__(
            f"These fields are set by the sign-in routes and cannot be written here: "
            f"{listed}. Omit them to keep the stored values."
        )


class SubscriptionProviderMismatch(SecretsError):
    """The route does not apply to this connection's provider.

    A ChatGPT connection signs in through the device login routes. A Claude connection takes
    a pasted token, which never refreshes, so it has no device login and nothing to push.
    """

    def __init__(self, *, provider: str):
        self.provider = provider
        super().__init__(
            f"This route does not apply to a {provider} subscription connection."
        )


class SubscriptionTokenError(SecretsError):
    """A pasted subscription token was not stored. Nothing on the row changed."""

    code: str
    retryable: bool
    next_step: str


class SubscriptionTokenRejected(SubscriptionTokenError):
    """The value is not a setup-token, or Anthropic refused it."""

    code = "subscription_token_rejected"
    retryable = False
    next_step = "Run `claude setup-token` again and paste the new token."

    def __init__(self, message: str = "Claude did not accept this token."):
        super().__init__(message)


class SubscriptionTokenUnverified(SubscriptionTokenError):
    """Anthropic could not be reached, or gave an answer that proves nothing."""

    code = "subscription_token_unverified"
    retryable = True
    next_step = "Try again in a moment."

    def __init__(self, message: str = "Agenta could not check this token with Claude."):
        super().__init__(message)


# -- organization credentials (M5) -----------------------------------------------------


class OrganizationSecretKindNotShareable(SecretsError):
    """Only `provider_key` (of an LLM provider family) and `custom_provider` can be shared."""

    def __init__(self, *, kind: str):
        self.kind = kind
        super().__init__("This kind of credential cannot be shared with projects.")


class OrganizationSecretNotServed(SecretsError):
    """The LLM gateway does not serve this deployment, so its value could reach a run only
    in plaintext."""

    def __init__(self, *, deployment_kind: str):
        self.deployment_kind = deployment_kind
        super().__init__(
            "The LLM gateway does not serve this deployment, so it cannot be shared "
            "with projects."
        )


class OrganizationSecretValueTooShort(SecretsError):
    """A credential value under the gateway's echo-scan minimum, after the surrounding
    whitespace is removed: the scan could not catch it in an upstream answer."""

    def __init__(self, *, min_length: int):
        self.min_length = min_length
        super().__init__(
            "This credential is too short to be shared. Use a value of at least "
            f"{min_length} characters."
        )


class OrganizationSecretValueNotScannable(SecretsError):
    """A credential value holds a character a JSON encoder escapes (a quote, a backslash,
    `<`, `>`, `&`, a space, a control or non-ASCII character), so an upstream could echo it
    in a spelling the gateway's scan does not search for."""

    def __init__(self):
        super().__init__(
            "This credential holds characters that cannot be shared. Use letters, digits "
            "and common symbols only."
        )


class ProjectLimitNotAllowed(SecretsError):
    """`selected_projects` in OSS, or in EE without the RBAC entitlement."""

    code = "project_limit_not_allowed"

    def __init__(self):
        super().__init__(
            "Limiting a credential to selected projects is not available for this "
            "organization."
        )


class ProjectNotInOrganization(SecretsError):
    """A limit names a project of another organization, or an unknown project."""

    code = "project_not_in_organization"

    def __init__(self, *, project_ids=()):
        self.project_ids = list(project_ids)
        super().__init__("Every project must belong to this organization.")


class OrganizationSecretNotFound(SecretsError):
    """The id is not a shareable organization row of this organization (an SSO id
    answers this too)."""

    def __init__(self):
        super().__init__("Secret not found")


class SecretStorageError(SecretsError):
    """An unexpected database error in a secrets write.

    Raised `from None` with a fixed message: the SQL parameters of a secrets write hold the
    plaintext value (it is a bind parameter of `pgp_sym_encrypt`), so neither the message
    nor the traceback may carry the driver error."""

    def __init__(self):
        super().__init__("The credential could not be stored.")


class PersonalSecretKindNotSupported(SecretsError):
    """A person may store only custom secrets through the vault routes."""

    code = "kind_not_supported"

    def __init__(self, kind):
        self.kind = getattr(kind, "value", kind)
        super().__init__("You can only add custom secrets to your own accounts.")


class SecretDoesNotOpen(SecretsError):
    """A stored value that does not open. It is not "no secret"."""

    def __init__(self):
        super().__init__("The credential could not be opened.")


class DataKeyDoesNotOpen(SecretDoesNotOpen):
    """The master key is the right one, and does not open the data key."""

    def __init__(self, *, data_key_id: UUID):
        self.data_key_id = data_key_id
        super().__init__()


class MasterKeyNotAccepted(SecretDoesNotOpen):
    """The settings of this process do not accept the key. The value itself may be intact,
    so nobody may treat it as lost."""


class MasterKeyUnavailable(SecretsError):
    """The key service gave no answer. The API answers 503."""

    def __init__(self):
        super().__init__(
            "Stored credentials cannot be read right now. Try again in a few minutes."
        )


class MasterKeyRefused(SecretsError):
    """The key service refused the request or gave an answer that is not valid."""

    def __init__(self):
        super().__init__("The master key could not be used.")


class MasterKeyMisconfigured(SecretsError):
    """The settings do not fit the data keys in the database. The message names the
    setting, for the operator."""


class SecretNotReadable(SecretsError):
    """A stored value exists, but it does not open. Never the same as "no secret"."""

    def __init__(self, message: str = "The stored credential could not be opened."):
        super().__init__(message)


class SecretTemporarilyNotReadable(SecretNotReadable):
    """A stored value cannot be opened right now. A later try can succeed."""

    def __init__(
        self,
        message: str = "The stored credential could not be opened right now.",
    ):
        super().__init__(message)
