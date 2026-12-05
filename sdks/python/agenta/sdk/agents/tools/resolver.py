"""Resolution of canonical tool configuration into runnable specifications."""

from __future__ import annotations

import os
from typing import Dict, List, Mapping, Optional, Sequence

from agenta.sdk.agents.pi_builtins import PI_BUILTIN_TOOL_NAMES
from agenta.sdk.utils.logging import get_module_logger

from .errors import (
    DuplicateToolNameError,
    GatewayToolResolutionError,
    MissingToolSecretError,
    PlatformApiUnavailableError,
    ReservedToolNameError,
    UnsupportedToolProviderError,
)
from .interfaces import (
    GatewayConnectionResolver,
    GatewayToolResolver,
    PlatformToolResolver,
    ToolSecretProvider,
    WorkflowToolResolver,
)
from .models import (
    AGENTA_TOOLS,
    ADDITIONAL_BUILDER_AGENT_TOOLS,
    AgentaToolsConfig,
    BuiltinToolConfig,
    ClientToolConfig,
    ClientToolSpec,
    CodeToolConfig,
    CodeToolSpec,
    GatewayConnectionToolConfig,
    GatewayToolConfig,
    MissingSecretPolicy,
    PermissionMode,
    PlatformToolConfig,
    ReferenceToolConfig,
    ResolvedGatewayPolicy,
    ResolvedToolSet,
    SESSION_WRITE_CALL_REFS,
    CallbackToolSpec,
    Permission,
    ToolCallback,
    ToolConfig,
    ToolSpec,
    effective_permission,
    stricter_permission,
)
from ..permission_rules import PermissionRule

log = get_module_logger(__name__)


class EnvironmentToolSecretProvider:
    """Read declared tool secrets from the current process environment."""

    async def get_many(self, names: Sequence[str]) -> Mapping[str, str]:
        return {
            name: value for name in names if (value := os.environ.get(name)) is not None
        }


def _apply_tool_metadata(tool_spec: ToolSpec, tool_config: ToolConfig) -> ToolSpec:
    """Return a new spec carrying the config's rendering and explicit permission metadata."""
    return tool_spec.model_copy(
        update={
            "render": tool_config.render,
            "permission": tool_config.permission,
        }
    )


def _build_code_tool_spec(
    *,
    tool_config: CodeToolConfig,
    env: Mapping[str, str],
) -> CodeToolSpec:
    return _apply_tool_metadata(
        CodeToolSpec(
            name=tool_config.name,
            description=tool_config.description or tool_config.name,
            input_schema=tool_config.input_schema,
            runtime=tool_config.runtime,
            code=tool_config.script,
            env=dict(env),
        ),
        tool_config,
    )


def _build_client_tool_spec(*, tool_config: ClientToolConfig) -> ClientToolSpec:
    return _apply_tool_metadata(
        ClientToolSpec(
            name=tool_config.name,
            description=tool_config.description or tool_config.name,
            input_schema=tool_config.input_schema,
        ),
        tool_config,
    )


def _reject_reserved_tool_name(name: str) -> None:
    # The harness registers custom tools by name beside its built-ins, so a same-named custom
    # tool would silently replace the built-in the platform activates on every run.
    if name.strip().lower() in PI_BUILTIN_TOOL_NAMES:
        raise ReservedToolNameError(name)


def _check_tool_name(name: str, seen: set[str]) -> None:
    _reject_reserved_tool_name(name)
    if name in seen:
        raise DuplicateToolNameError(name)
    seen.add(name)


def _declared_config_name(tool_config: ToolConfig) -> Optional[str]:
    """The tool name a config declares, if any, before adapters turn it into specs.

    Returns ``None`` for legacy ``builtin`` entries (ignored, never produce specs), for
    gateway configs that omit ``name`` (the adapter then derives ``integration__action``),
    and for anything that is not a recognized tool config (left to downstream validation).
    """
    if isinstance(tool_config, ReferenceToolConfig):
        return tool_config.tool_name
    if isinstance(tool_config, PlatformToolConfig):
        return tool_config.op
    if isinstance(tool_config, (CodeToolConfig, ClientToolConfig, GatewayToolConfig)):
        return tool_config.name
    return None


def _validate_declared_config_names(tool_configs: Sequence[ToolConfig]) -> None:
    """Reject reserved or duplicate declared tool names up front.

    Runs before any secret lookup or adapter call so a payload that will always be refused
    never makes the resolver do work, and a reserved-named ``code`` tool with a missing
    secret surfaces ``ReservedToolNameError`` instead of ``MissingToolSecretError``.
    Adapter-produced spec names (e.g. a gateway ``integration__action`` fallback) are not
    visible here and stay covered by the final :func:`_validate_unique_names` pass.
    """
    seen: set[str] = set()
    for tool_config in tool_configs:
        name = _declared_config_name(tool_config)
        if name is None:
            continue
        if isinstance(tool_config, ReferenceToolConfig):
            # A reference tool's model-visible name is DERIVED: its workflow slug, sanitized to
            # the provider's tool-name pattern. Two slugs can therefore arrive here sharing one
            # name, and the workflow adapter gives them distinct names before they reach the wire
            # while `_validate_unique_names` still checks the result. Rejecting here would refuse
            # a pair the adapter handles. The reserved-name check still applies — that one is
            # about shadowing a built-in.
            _reject_reserved_tool_name(name)
            continue
        _check_tool_name(name, seen)


# The playground build kit embeds these client tools for every agent. A revision saved before
# a tool joined the kit may carry its own copy, embedded by hand, and the playground overlay
# merges tools by embed slug or by name, so an inline copy or an id-based embed survives next to
# the kit's entry. An agent can also list its own form of one of them (the builder's
# `request_secret` names the agent that gets the secret). Either way it is one tool.
RESERVED_CLIENT_TOOL_NAMES = frozenset(
    {"request_connection", "request_input", "request_secret"}
)


def _drop_duplicate_reserved_client_tools(
    tool_configs: Sequence[ToolConfig],
) -> List[ToolConfig]:
    """Keep the first copy of each reserved client tool; leave everything else alone.

    The agent's own tools come before the overlays the playground appends (the build kit, the
    secret setup), so the first copy is the agent's: its form of the tool wins over the kit's.
    """
    kept: List[ToolConfig] = []
    seen: set[str] = set()
    for tool_config in tool_configs:
        if (
            isinstance(tool_config, ClientToolConfig)
            and tool_config.name in RESERVED_CLIENT_TOOL_NAMES
        ):
            if tool_config.name in seen:
                log.warning(
                    "tool %r: a second copy of this platform tool was dropped; the first "
                    "copy is kept",
                    tool_config.name,
                )
                continue
            seen.add(tool_config.name)
        kept.append(tool_config)
    return kept


# Their binding reads the run's session ID, so a run without one cannot call them.
_SESSION_TOOLS = frozenset({"get_current_session", "rename_session"})


def _expand_agenta_tools(
    tool_configs: Sequence[ToolConfig], *, session_id: Optional[str]
) -> List[PlatformToolConfig]:
    """One platform tool per Agenta tool an ``agenta_tools`` entry lists, with its value as the
    permission. A tool the run already has a platform entry for, the author's own or the
    playground build kit's, keeps that entry and is not added again. An ``ask`` still applies
    to that entry (see ``_hold_agenta_tools_asks``)."""
    present = {c.op for c in tool_configs if isinstance(c, PlatformToolConfig)}
    added: List[PlatformToolConfig] = []
    for entry in tool_configs:
        if not isinstance(entry, AgentaToolsConfig):
            continue
        for op, permission in entry.tools.items():
            if op not in AGENTA_TOOLS and op not in ADDITIONAL_BUILDER_AGENT_TOOLS:
                log.warning(
                    "agenta_tools: %r is in neither AGENTA_TOOLS nor "
                    "ADDITIONAL_BUILDER_AGENT_TOOLS; ignored",
                    op,
                )
                continue
            if op in present or (op in _SESSION_TOOLS and not session_id):
                continue
            present.add(op)
            added.append(PlatformToolConfig(op=op, permission=permission))
    return added


def _hold_agenta_tools_asks(tool_configs: Sequence[ToolConfig]) -> List[ToolConfig]:
    """``tool_configs`` with an ``ask`` from the ``agenta_tools`` entry applied to a platform
    entry for the same op. The playground build kit adds such entries with ``allow``, and
    without this the agent's own ``ask`` would be lost in every playground and chat run. A
    stricter platform entry (``ask`` or ``deny``) is kept as it is."""
    asks = {
        op
        for entry in tool_configs
        if isinstance(entry, AgentaToolsConfig)
        for op, permission in entry.tools.items()
        if permission == "ask"
    }
    if not asks:
        return list(tool_configs)
    return [
        config.model_copy(update={"permission": "ask"})
        if isinstance(config, PlatformToolConfig)
        and config.op in asks
        and config.permission in (None, "allow")
        else config
        for config in tool_configs
    ]


def _configured_permission(
    spec: CallbackToolSpec,
    *,
    permission_default: PermissionMode,
    permission_rules: Sequence[PermissionRule],
) -> Permission:
    """The permission the runner gives this tool when the gate does not change it, by the
    runner's own order (``effectivePermission`` in ``services/runner/src/permission-plan.ts``):
    the spec's permission, else the strictest authored rule that names the tool, else the
    agent mode. A rule with an argument prefix (``name(prefix:*)``) only makes the result
    stricter here, because the gate gives one permission to every call of the tool."""
    if spec.permission is not None:
        return spec.permission
    named: Optional[Permission] = None
    prefixed: List[Permission] = []
    for rule in permission_rules:
        pattern, permission = rule["pattern"], rule["permission"]
        if pattern == spec.name:
            named = (
                permission if named is None else stricter_permission(named, permission)
            )
        elif pattern.endswith(":*)") and pattern.split("(", 1)[0] == spec.name:
            prefixed.append(permission)
    configured = (
        named
        if named is not None
        else effective_permission(None, spec.read_only, permission_default)
    )
    for permission in prefixed:
        configured = stricter_permission(configured, permission)
    return configured


def gate_session_writes(
    tool_specs: Sequence[ToolSpec],
    tool_configs: Sequence[ToolConfig],
    *,
    permission_default: PermissionMode,
    permission_rules: Sequence[PermissionRule] = (),
) -> List[ToolSpec]:
    """Send the session writes to the runner as ``ask`` unless their own permission is
    ``deny``, so that the runner's gate asks the server (``resolve_gate``, design D34).

    Each of them carries ``configured_permission`` (the permission the runner would give
    it without this change, authored rules included) and ``target_permissions`` (the
    permission set on each Subagent entry, by the entry's slug; the stricter one when two
    entries share a slug)."""
    entry_permissions: Dict[str, Permission] = {}
    for config in tool_configs:
        if isinstance(config, ReferenceToolConfig) and config.permission is not None:
            earlier = entry_permissions.get(config.slug)
            entry_permissions[config.slug] = (
                config.permission
                if earlier is None
                else stricter_permission(earlier, config.permission)
            )
    gated: List[ToolSpec] = []
    for spec in tool_specs:
        if (
            not isinstance(spec, CallbackToolSpec)
            or spec.call_ref not in SESSION_WRITE_CALL_REFS
        ):
            gated.append(spec)
            continue
        configured = _configured_permission(
            spec,
            permission_default=permission_default,
            permission_rules=permission_rules,
        )
        gated.append(
            spec.model_copy(
                update={
                    "permission": "deny" if configured == "deny" else "ask",
                    "configured_permission": configured,
                    "target_permissions": dict(entry_permissions),
                }
            )
        )
    return gated


def _validate_unique_names(tool_specs: Sequence[ToolSpec]) -> None:
    seen: set[str] = set()
    for tool_spec in tool_specs:
        _check_tool_name(tool_spec.name, seen)


def _dropped_gateway_tool_warning(
    tool_config: GatewayToolConfig, error: GatewayToolResolutionError
) -> str:
    """Message for a gateway tool dropped because it failed to resolve.

    Names the tool (its declared name, else its full reference) and carries the resolver's
    own reason string, which already names the failing action for the stale-action (404)
    case. Surfaced as a warning so a dropped tool is never silent.
    """
    label = tool_config.name or tool_config.reference
    return f"gateway tool '{label}' failed to resolve and was dropped: {error}"


class ToolResolver:
    """Resolve canonical tool configuration through injected secret and gateway adapters."""

    def __init__(
        self,
        *,
        secret_provider: Optional[ToolSecretProvider] = None,
        gateway_resolver: Optional[GatewayToolResolver] = None,
        gateway_connection_resolver: Optional[GatewayConnectionResolver] = None,
        workflow_resolver: Optional[WorkflowToolResolver] = None,
        platform_resolver: Optional[PlatformToolResolver] = None,
        missing_secret_policy: MissingSecretPolicy = MissingSecretPolicy.ERROR,
    ) -> None:
        self._secret_provider = secret_provider or EnvironmentToolSecretProvider()
        self._gateway_resolver = gateway_resolver
        self._gateway_connection_resolver = gateway_connection_resolver
        self._workflow_resolver = workflow_resolver
        self._platform_resolver = platform_resolver
        self._missing_secret_policy = missing_secret_policy

    async def resolve(
        self,
        tool_configs: Sequence[ToolConfig],
        *,
        # The agent-wide mode the gateway permission compiler applies to an ``inherit``
        # value. A per-RUN value, so it is an argument here rather than constructor state:
        # one resolver reused across agents must not pin the first agent's mode. Every
        # other arm ignores it. ``AgentTemplate.permission_default`` owns the real default;
        # this one only keeps a resolver usable without an agent template.
        permission_default: PermissionMode = "allow_reads",
        session_id: Optional[str] = None,
        # The authored ``harness.permissions`` rules as the runner gets them
        # (``wire_author_permission_rules``). Only the session writes read them.
        permission_rules: Sequence[PermissionRule] = (),
    ) -> ResolvedToolSet:
        tool_configs = _drop_duplicate_reserved_client_tools(tool_configs)
        _validate_declared_config_names(tool_configs)
        agenta_configs = _expand_agenta_tools(tool_configs, session_id=session_id)
        tool_configs = _hold_agenta_tools_asks(tool_configs)
        for tool_config in tool_configs:
            if isinstance(tool_config, BuiltinToolConfig):
                log.warning(
                    "tool %r: built-in tools are always available and are no longer "
                    "configured here; this entry was ignored (use harness.permissions to "
                    "allow, ask or deny it)",
                    tool_config.name,
                )
        code_configs = [
            tool_config
            for tool_config in tool_configs
            if isinstance(tool_config, CodeToolConfig)
        ]
        client_configs = [
            tool_config
            for tool_config in tool_configs
            if isinstance(tool_config, ClientToolConfig)
        ]
        gateway_configs = [
            tool_config
            for tool_config in tool_configs
            if isinstance(tool_config, GatewayToolConfig)
        ]
        connection_configs = [
            tool_config
            for tool_config in tool_configs
            if isinstance(tool_config, GatewayConnectionToolConfig)
        ]
        reference_configs = [
            tool_config
            for tool_config in tool_configs
            if isinstance(tool_config, ReferenceToolConfig)
        ]
        platform_configs = [
            tool_config
            for tool_config in tool_configs
            if isinstance(tool_config, PlatformToolConfig)
        ]

        secret_names = sorted(
            {
                secret_name
                for tool_config in code_configs
                for secret_name in tool_config.secrets
            }
        )
        secret_values = (
            dict(await self._secret_provider.get_many(secret_names))
            if secret_names
            else {}
        )

        tool_specs: list[ToolSpec] = []
        warnings: list[str] = []
        for tool_config in code_configs:
            missing = [
                secret_name
                for secret_name in tool_config.secrets
                if secret_name not in secret_values
            ]
            if missing and self._missing_secret_policy == MissingSecretPolicy.ERROR:
                raise MissingToolSecretError(
                    tool_name=tool_config.name,
                    secret_names=missing,
                )
            env = {
                secret_name: secret_values[secret_name]
                for secret_name in tool_config.secrets
                if secret_name in secret_values
            }
            tool_specs.append(_build_code_tool_spec(tool_config=tool_config, env=env))

        tool_specs.extend(
            _build_client_tool_spec(tool_config=tool_config)
            for tool_config in client_configs
        )

        tool_callback: Optional[ToolCallback] = None
        # A ``type:"reference"`` workflow tool resolves to the same ``callback`` executor as a
        # gateway tool: a ``CallbackToolSpec`` (``call_ref = workflow.{axis}.*``) plus the single
        # shared ``ToolCallback`` to the server-side execute endpoint. The runner needs no new
        # ``kind``; the server-side ``/tools/call`` routes by the ``workflow.*`` prefix.
        if reference_configs:
            if self._workflow_resolver is None:
                raise UnsupportedToolProviderError("workflow")
            workflow_resolution = await self._workflow_resolver.resolve(
                reference_configs
            )
            tool_specs = [*workflow_resolution.tool_specs, *tool_specs]
            tool_callback = workflow_resolution.tool_callback

        # A ``type:"platform"`` tool exposes an EXISTING Agenta endpoint. It resolves to the same
        # ``callback`` executor as gateway/workflow — a ``CallbackToolSpec`` plus the single shared
        # ``ToolCallback`` — but each spec carries a direct ``call`` descriptor, so the runner calls
        # the endpoint directly (no ``/tools/call`` hop). The catalog supplies the description, the
        # endpoint, the input schema, and the run-context ``context_bindings``.
        if platform_configs:
            if self._platform_resolver is None:
                raise UnsupportedToolProviderError("platform")
            platform_resolution = await self._platform_resolver.resolve(
                platform_configs, permission_default=permission_default
            )
            tool_specs = [*platform_resolution.tool_specs, *tool_specs]
            tool_callback = platform_resolution.tool_callback or tool_callback

        # Resolved apart from the author's platform tools so that a run with no Agenta API, a
        # standalone SDK run, still starts: it only loses these tools.
        if agenta_configs:
            try:
                if self._platform_resolver is None:
                    raise PlatformApiUnavailableError("no platform tool resolver")
                agenta_resolution = await self._platform_resolver.resolve(
                    agenta_configs, permission_default=permission_default
                )
            except PlatformApiUnavailableError as error:
                warning = f"Agenta tools were skipped: {error}"
                log.warning("agent: %s", warning)
                warnings.append(warning)
            else:
                tool_specs = [*agenta_resolution.tool_specs, *tool_specs]
                tool_callback = agenta_resolution.tool_callback or tool_callback

        if gateway_configs:
            if self._gateway_resolver is None:
                raise UnsupportedToolProviderError(gateway_configs[0].provider)
            # Resolve each gateway tool independently so one dead tool (e.g. a Composio action
            # that has left the catalog and now 404s) is dropped with a named warning instead of
            # bricking the whole run. The tools that do resolve are kept and the run proceeds.
            gateway_specs: list[ToolSpec] = []
            for gateway_config in gateway_configs:
                try:
                    gateway_resolution = await self._gateway_resolver.resolve(
                        [gateway_config]
                    )
                except GatewayToolResolutionError as error:
                    # Only a per-tool "action not found" (HTTP 404, the F-019 stale-action case)
                    # is dropped: the backend has told us this specific action left the catalog.
                    # Any other failure — missing API base, transport error, HTTP 400/500, or a
                    # malformed backend response — is systemic (it would hit every tool), so it
                    # must fail the run loudly rather than silently drop every tool.
                    if error.status != 404:
                        raise
                    warning = _dropped_gateway_tool_warning(gateway_config, error)
                    log.warning("agent: %s", warning)
                    warnings.append(warning)
                    continue
                gateway_specs.extend(gateway_resolution.tool_specs)
                # Gateway, workflow, and platform callbacks all point at ``{api}/tools/call``
                # with the same per-request auth, so the single shared callback is identical;
                # keep one.
                tool_callback = gateway_resolution.tool_callback or tool_callback
            tool_specs = [*gateway_specs, *tool_specs]

        # A ``type:"gateway_connection"`` entry covers a whole integration. It never produces a
        # tool per action: the agent gets the same two derived tools whatever it configures, and
        # the per-tool decisions ride the run request as the private resolved policy instead. The
        # branch sits beside the legacy one rather than replacing it, because one revision may
        # hold both formats for the whole migration window (plan decision 3).
        gateway_policy: Optional[ResolvedGatewayPolicy] = None
        if connection_configs:
            if self._gateway_connection_resolver is None:
                raise UnsupportedToolProviderError(
                    connection_configs[0].connection.provider
                )
            # One request for every connection entry, not one per entry: the API answers each
            # with a whole catalog slice, so a second round trip would buy nothing. A failure
            # here fails the run — unlike the legacy 404 case, there is no single dead action to
            # drop, and a dropped integration would silently become an unconfigured one.
            connection_resolution = (
                await self._gateway_connection_resolver.resolve_connections(
                    connection_configs,
                    mode=permission_default,
                )
            )
            tool_specs = [*connection_resolution.tool_specs, *tool_specs]
            tool_callback = connection_resolution.tool_callback or tool_callback
            gateway_policy = connection_resolution.gateway_policy
            warnings.extend(connection_resolution.warnings)

        tool_specs = gate_session_writes(
            tool_specs,
            tool_configs,
            permission_default=permission_default,
            permission_rules=permission_rules,
        )
        _validate_unique_names(tool_specs)
        return ResolvedToolSet(
            tool_specs=tool_specs,
            tool_callback=tool_callback,
            warnings=warnings,
            gateway_policy=gateway_policy,
        )
