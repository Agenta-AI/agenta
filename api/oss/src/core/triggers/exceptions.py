from typing import Optional


class TriggersError(Exception):
    """Base exception for the triggers domain."""

    def __init__(self, message: str = "Triggers error"):
        self.message = message
        super().__init__(self.message)


class ProviderNotFoundError(TriggersError):
    """Raised when the requested provider_key has no registered adapter."""

    def __init__(self, provider_key: str):
        self.provider_key = provider_key
        super().__init__(f"Provider not found: {provider_key}")


class ProviderNotConfiguredError(TriggersError):
    """Raised when provider_key names a provider this deployment recognizes, but
    whose adapter was not registered because required configuration (e.g. an API
    key) is missing. Distinct from ``ProviderNotFoundError`` so the API boundary
    can tell a self-hoster "set this env var" instead of a bare 404.
    """

    def __init__(self, provider_key: str, *, env_var: str):
        self.provider_key = provider_key
        self.env_var = env_var
        super().__init__(
            f"{provider_key} is not configured on this deployment. "
            f"Set {env_var} to enable it."
        )


class SubscriptionNotFoundError(TriggersError):
    """Raised when a subscription_id does not exist in the project."""

    def __init__(self, *, subscription_id: str):
        self.subscription_id = subscription_id
        super().__init__(f"Trigger subscription not found: {subscription_id}")


class TriggerReferenceInvalid(TriggersError):
    """Raised when a bound workflow reference cannot be resolved to a revision."""

    def __init__(
        self,
        message: str = "Bound workflow reference could not be resolved.",
    ):
        super().__init__(message)


class ScheduleNotFoundError(TriggersError):
    """Raised when a schedule_id does not exist in the project."""

    def __init__(self, *, schedule_id: str):
        self.schedule_id = schedule_id
        super().__init__(f"Trigger schedule not found: {schedule_id}")


class TriggerScheduleInvalid(TriggersError):
    """Raised when a schedule's cron expression is not a valid 5-field expression."""

    def __init__(
        self,
        message: str = "Schedule must be a valid 5-field cron expression.",
        *,
        schedule: Optional[str] = None,
        reason: Optional[str] = None,
    ):
        self.schedule = schedule
        self.reason = reason
        super().__init__(message)


class OwnerConfirmationRequired(TriggersError):
    """Raised when someone other than a trigger's owner turns it on while the
    revision it would run waits for the owner's confirmation."""

    def __init__(self) -> None:
        super().__init__(
            "Only the trigger's owner can turn it on again, because someone else "
            "changed the workflow it runs."
        )


class SubscriptionBusyError(TriggersError):
    """Raised when another change of the same subscription does not end in time."""

    def __init__(self) -> None:
        super().__init__(
            "This automation is being changed right now. Try again in a moment."
        )


class WebhookAddressError(TriggersError):
    """Raised when an organization's Composio project sends its events to another
    address than this deployment's."""

    def __init__(self) -> None:
        super().__init__(
            "App events of this organization go to another address. An operator must "
            "correct the webhook of its Composio project."
        )


class ConnectionNotFoundError(TriggersError):
    """Raised when a subscription references a connection that does not exist."""

    def __init__(self, *, connection_id: str):
        self.connection_id = connection_id
        super().__init__(f"Connection not found: {connection_id}")


class AdapterError(TriggersError):
    """Raised when an adapter operation fails."""

    def __init__(
        self,
        *,
        provider_key: str,
        operation: str,
        detail: Optional[str] = None,
    ):
        self.provider_key = provider_key
        self.operation = operation
        # The provider's own text stays on `detail`, for the caller's answer. The message,
        # which a traceback prints, names only the operation.
        self.detail = detail
        super().__init__(f"Adapter error ({provider_key}.{operation})")
