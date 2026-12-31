from typing import List, Optional


class ToolsError(Exception):
    """Base exception for the tools domain."""

    def __init__(self, message: str = "Tools error"):
        self.message = message
        super().__init__(self.message)


class ProviderNotFoundError(ToolsError):
    """Raised when the requested provider_key has no registered adapter."""

    def __init__(self, provider_key: str):
        self.provider_key = provider_key
        super().__init__(f"Provider not found: {provider_key}")


class ProviderNotConfiguredError(ToolsError):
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


class ConnectionNotFoundError(ToolsError):
    """Raised when a connection cannot be found."""

    def __init__(
        self,
        *,
        provider_key: Optional[str] = None,
        integration_key: Optional[str] = None,
        connection_slug: Optional[str] = None,
        connection_id: Optional[str] = None,
    ):
        self.provider_key = provider_key
        self.integration_key = integration_key
        self.connection_slug = connection_slug
        self.connection_id = connection_id

        if connection_id:
            msg = f"Connection not found: {connection_id}"
        else:
            msg = f"Connection not found: {provider_key}/{integration_key}/{connection_slug}"
        super().__init__(msg)


class ActionNotFoundError(ToolsError):
    """Raised when a catalog action cannot be found for an integration."""

    def __init__(
        self,
        *,
        provider_key: str,
        integration_key: str,
        action_key: str,
    ):
        self.provider_key = provider_key
        self.integration_key = integration_key
        self.action_key = action_key
        super().__init__(
            f"Action not found: {provider_key}/{integration_key}/{action_key}"
        )


class ToolKeyNotFoundError(ToolsError):
    """Raised when a requested tool key is absent from its integration's catalog.

    ``suggestions`` holds the closest keys from that same integration, so the model can
    correct a typo or a key the catalog dropped since the agent was configured.
    """

    def __init__(
        self,
        *,
        integration_key: str,
        tool_key: str,
        suggestions: Optional[List[str]] = None,
    ):
        self.integration_key = integration_key
        self.tool_key = tool_key
        self.suggestions = suggestions or []
        super().__init__(f"Unknown tool for {integration_key}: {tool_key}")


class ToolNotInIntegrationError(ToolsError):
    """Raised when a key resembles a tool of some other integration than the named one.

    Distinct from :class:`ToolKeyNotFoundError`: the key is not a near miss of anything
    in this catalog, so the thing to correct is the integration, not a typo, and there
    is no useful key to suggest.
    """

    def __init__(
        self,
        *,
        integration_key: str,
        tool_key: str,
    ):
        self.integration_key = integration_key
        self.tool_key = tool_key
        super().__init__(f"{tool_key} is not a tool of {integration_key}")


class ConnectionSlugConflictError(ToolsError):
    """Raised when a connection slug already exists for the integration."""

    def __init__(
        self,
        *,
        provider_key: str,
        integration_key: str,
        connection_slug: str,
    ):
        self.provider_key = provider_key
        self.integration_key = integration_key
        self.connection_slug = connection_slug
        super().__init__(
            f"Connection slug already exists: {provider_key}/{integration_key}/{connection_slug}"
        )


class ConnectionInactiveError(ToolsError):
    """Raised when trying to use an inactive or revoked connection."""

    def __init__(
        self,
        *,
        connection_id: str,
        detail: Optional[str] = None,
    ):
        self.connection_id = connection_id
        self.detail = detail
        msg = f"Connection is inactive or revoked: {connection_id}"
        if detail:
            msg += f" - {detail}"
        super().__init__(msg)


class ConnectionInvalidError(ToolsError):
    """Raised when a connection exists but is not yet valid (credentials missing)."""

    def __init__(
        self,
        *,
        connection_slug: str,
        detail: Optional[str] = None,
    ):
        self.connection_slug = connection_slug
        self.detail = detail
        msg = f"Connection credentials not established: {connection_slug}"
        if detail:
            msg += f" - {detail}"
        super().__init__(msg)


class ToolSlugInvalidError(ToolsError):
    """Raised when a tool slug contains invalid characters or has the wrong format."""

    def __init__(self, slug: str, detail: Optional[str] = None):
        self.slug = slug
        self.detail = detail
        msg = f"Invalid tool slug: {slug}"
        if detail:
            msg += f" — {detail}"
        super().__init__(msg)


class ToolNotConnectedError(ToolsError):
    """Raised when trying to invoke a tool with no active connection."""

    def __init__(self, slug: str):
        self.slug = slug
        super().__init__(f"Tool not connected: {slug}")


class ToolAmbiguousError(ToolsError):
    """Raised when a tool slug is ambiguous (multiple connections, none specified)."""

    def __init__(
        self,
        *,
        slug: str,
        available_connections: Optional[List[str]] = None,
    ):
        self.slug = slug
        self.available_connections = available_connections or []
        super().__init__(
            f"Ambiguous tool slug: {slug}. "
            f"Available connections: {', '.join(self.available_connections)}"
        )


class DiscoveryUnsupportedError(ToolsError):
    """Raised when a provider has no semantic tool-discovery (search) capability."""

    def __init__(self, provider_key: str):
        self.provider_key = provider_key
        super().__init__(f"Tool discovery is not supported by provider: {provider_key}")


class AdapterError(ToolsError):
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


class PlatformToolHandlerError(ToolsError):
    """Base for reserved ``tools.agenta.*`` handler failures.

    ``status_code`` is the HTTP status the API boundary maps the error to; subclasses
    override it instead of raising ``HTTPException`` from the core layer.
    """

    status_code = 400


class PlatformToolHandlerNotFound(PlatformToolHandlerError):
    """Raised when a reserved call_ref has no registered handler."""

    status_code = 404


class PlatformToolHandlerUnavailable(PlatformToolHandlerError):
    """Raised when a handler exists but its backing service is not wired on this deployment."""

    status_code = 501


class PlatformToolHandlerRefused(PlatformToolHandlerError):
    """Raised when a request is well-formed but violates a handler policy (e.g. recursion)."""

    status_code = 400
