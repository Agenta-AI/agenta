from oss.src.core.webhooks.types import WebhookSubscription


class WebhookAuthorizationSecretRequiredError(Exception):
    def __init__(
        self,
        *,
        message: str = "A secret is required when auth_mode is 'authorization'",
    ):
        self.message = message

        super().__init__(message)


class WebhookSubscriptionNotFoundError(Exception):
    def __init__(
        self,
        *,
        subscription_id: str,
    ):
        self.subscription_id = subscription_id

        message = f"Webhook subscription '{subscription_id}' not found"

        super().__init__(message)


class WebhookSecretNotReadableError(Exception):
    """The subscription has a stored secret, and it could not be opened. Not the same as a
    subscription without a secret. `temporary` says that a later try can succeed."""

    def __init__(
        self,
        *,
        subscription: WebhookSubscription,
        temporary: bool,
    ):
        self.subscription = subscription
        self.temporary = temporary
        self.message = "The secret of this webhook could not be opened."

        super().__init__(self.message)
