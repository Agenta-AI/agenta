"""``agent_v0``: the canonical agent handler, composition-injectable (specs.md `agent_v0`).

Owns stream/trim/force; composition (template, tool/MCP/connection resolvers, backend
selector) is injectable via `AgentComposition`, defaulting to env-driven SDK behavior. The
default composition also owns fail-closed capability/connection gating:
these are protocol-level safety behaviors, not service-specific, so a bare `agent_v0` (no
composition override) gets them for free instead of a permissive fallback.
"""

from __future__ import annotations

import asyncio
import os
import re
from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable, Dict, List, Optional
from uuid import UUID, uuid4

from opentelemetry import trace as otel_trace

from agenta.sdk.agents.dtos import AgentTemplate, SessionConfig, to_messages
from agenta.sdk.agents.permission_rules import wire_author_permission_rules
from agenta.sdk.agents.interfaces import Backend, Environment
from agenta.sdk.agents.capabilities import (
    harness_allows_deployment,
    harness_allows_mode,
    harness_allows_pair,
    harness_allows_provider,
)
from agenta.sdk.agents.connections import (
    ModelRef,
    ResolvedConnection,
    RuntimeAuthContext,
    UnsupportedConnectionModeError,
    UnsupportedDeploymentError,
    UnsupportedProviderError,
)
from agenta.sdk.agents.tools import (
    PlatformToolConfig,
    ResolvedToolSet,
    drop_person_only_tools,
)
from agenta.sdk.agents.adapters import SandboxAgentBackend, make_harness
from agenta.sdk.agents.errors import AgentRunFailed, SandboxNotAllowedError
from agenta.sdk.agents.utils.wire import sanitize_runner_error
from agenta.sdk.agents.sandbox_providers import sandbox_provider_enabled
from agenta.sdk.agents.mcp import ResolvedMCPServer
from agenta.sdk.agents.sandbox_credentials import (
    resolve_sandbox_credentials as _resolve_sandbox_credentials,
)
from agenta.sdk.agents.platform import (
    resolve_connection as _platform_resolve_connection,
)
from agenta.sdk.agents.platform import resolve_mcp as _platform_resolve_mcp
from agenta.sdk.agents.platform import (
    unready_mcp_servers as _platform_unready_mcp_servers,
)
from agenta.sdk.agents.platform.requirements import readiness_checked
from agenta.sdk.agents.requirements import (
    AgentNeedsSetupError,
    LlmReference,
    model_requirement_from_error,
)
from agenta.sdk.agents.tools import MissingSecretPolicy
from agenta.sdk.agents.platform import resolve_tools as _platform_resolve_tools
from agenta.sdk.agents.platform import CHANNEL_TOOL_OPS
from agenta.sdk.agents.platform import read_channel_tools as _platform_channel_tools
from agenta.sdk.agents.platform import (
    read_session_context as _platform_read_session_context,
    run_optional,
    session_context_timeout,
)

from agenta.sdk.agents.fold import fold, trim_to_trailing_unit
from agenta.sdk.agents.tracing import (
    record_sandbox as ambient_record_sandbox,
    record_usage as ambient_record_usage,
    run_context as ambient_run_context,
    trace_context as ambient_trace_context,
)
from agenta.sdk.agents.dtos import RunContext, RunContextRun, SessionContext

from agenta.sdk.engines.running.errors import (
    ForceNotSupportedV0Error,
    InvalidSessionIdV0Error,
)
from agenta.sdk.engines.tracing.server import current_product_span
from agenta.sdk.redaction.context import get_active_redactor, redaction_context
from agenta.sdk.redaction.redactor import Redactor
from agenta.sdk.redaction.seed import (
    is_non_secret_credential_locator,
    seed_from_request,
)
from agenta.sdk.models.workflows import (
    WorkflowInvokeRequestFlags,
    WorkflowServiceRequest,
)
from agenta.sdk.utils.header_masking import stored_values
from agenta.sdk.utils.logging import get_module_logger

log = get_module_logger(__name__)

# The platform's session id contract (api/oss/src/dbs/redis/sessions/contract.py).
_AGENT_SESSION_ID_RE = re.compile(r"^[a-zA-Z0-9_\-]{1,128}$")

ResolveToolsFn = Callable[..., Awaitable[ResolvedToolSet]]
ResolveMCPFn = Callable[..., Awaitable[List[ResolvedMCPServer]]]
ResolveConnectionFn = Callable[..., Awaitable[ResolvedConnection]]
ResolveSandboxCredentialsFn = Callable[..., Awaitable[List[Any]]]
ResolveSessionContextFn = Callable[..., Awaitable[Optional[SessionContext]]]
ResolveChannelToolsFn = Callable[..., Awaitable[List[str]]]
ResolveSessionConnectionFn = Callable[
    [ModelRef, RuntimeAuthContext], Awaitable[ResolvedConnection]
]
DefaultTemplateFn = Callable[[], AgentTemplate]
SelectBackendFn = Callable[[AgentTemplate], Backend]
TraceContextFn = Callable[[], Any]
RunContextFn = Callable[[], Any]
RecordUsageFn = Callable[[Optional[Dict[str, Any]]], None]
RecordSandboxFn = Callable[[Optional[str]], None]
UnreadyMCPFn = Callable[..., Awaitable[Any]]


def _default_template() -> AgentTemplate:
    return AgentTemplate()


def _default_select_backend(agent_template: AgentTemplate) -> Backend:
    """Env-driven default: `AGENTA_RUNNER_INTERNAL_URL` picks HTTP transport; else local cwd.

    A sandbox the deployment has not enabled is refused before any run — a bare `agent_v0`
    gets this protocol-level safety behavior for free, same as capability gating and MCP
    gating above. The runner remains the final authority; this is a pre-filter that reads the
    same `AGENTA_RUNNER_ENABLED_SANDBOX_PROVIDERS` registry.
    """
    if not sandbox_provider_enabled(agent_template.sandbox):
        raise SandboxNotAllowedError(sandbox=agent_template.sandbox)
    url = os.getenv("AGENTA_RUNNER_INTERNAL_URL", "").strip() or None
    return SandboxAgentBackend(sandbox=agent_template.sandbox, url=url, cwd=os.getcwd())


async def _default_resolve_tools(tools, **kwargs) -> ResolvedToolSet:
    return await _platform_resolve_tools(tools, **kwargs)


async def _default_resolve_mcp_servers(
    mcp_servers, **kwargs
) -> List[ResolvedMCPServer]:
    """Resolve external MCP server declarations for one run."""
    # Custom resolver hooks receive the already-resolved tool catalog so they
    # can synthesize builtin MCP entries. The platform resolver only dials the
    # declared MCP servers and has no use for that catalog.
    kwargs.pop("tool_specs", None)
    return await _platform_resolve_mcp(mcp_servers, **kwargs)


async def _default_resolve_connection(*, model, context) -> ResolvedConnection:
    return await _platform_resolve_connection(model=model, context=context)


async def _default_resolve_session_context(
    *, session_id, workflow_id
) -> Optional[SessionContext]:
    """The unbounded read. `_bounded_session_context` is the one deadline owner on this path."""
    return await _platform_read_session_context(
        session_id=session_id, workflow_id=workflow_id
    )


async def _bounded_session_context(
    resolve: ResolveSessionContextFn,
    *,
    session_id: Optional[str],
    workflow_id: Optional[str],
) -> Optional[SessionContext]:
    """Run the session-context resolver under one deadline, and swallow its failures.

    The facts are optional: the turn is correct without them, and the renderer says nothing
    about a fact it does not have. So no resolver may delay or break a turn. The deadline
    covers the WHOLE call, bounds the unwind, and propagates a caller's cancellation. It is
    the same helper the default resolver uses, so both paths behave identically.

    This is the ONLY deadline on this path. The default resolver reads without a bound of
    its own, so nothing nests: a nested pair would leave this grace period watching an inner
    wrapper unwind rather than the client that holds the connections. An injected resolver
    has no bound either, and this is what gives it one.

    The resolver is passed as a callable, not called here, so a resolver that raises before
    returning its awaitable is inside the boundary too.
    """
    return await run_optional(
        lambda: resolve(session_id=session_id, workflow_id=workflow_id),
        budget=session_context_timeout(),
        label="session context resolver",
    )


async def _with_channel_tools(
    resolve: ResolveChannelToolsFn, tools: list, *, workflow_id: Optional[str]
) -> list:
    """The run's tools plus the channel tools its connected bots allow, never saved to the
    agent's configuration. Bounded like the session context: a slow or failed check adds
    nothing and never breaks the turn. An author's own entry for an op wins, permission
    included. A stand-in for the Agenta tools kit, which will own this and replace it."""

    ops = await run_optional(
        lambda: resolve(workflow_id=workflow_id),
        budget=session_context_timeout(),
        label="channel tools resolver",
    )
    if not ops:
        return list(tools)
    # any declared tool with the op's name wins: a platform entry for the op, or a
    # client, code or other tool that already uses the name
    authored = {
        name
        for tool in tools
        for name in (getattr(tool, "op", None), getattr(tool, "name", None))
        if isinstance(name, str)
    }
    added = [
        PlatformToolConfig(op=op)
        for op in CHANNEL_TOOL_OPS
        if op in ops and op not in authored
    ]
    return [*tools, *added]


async def _await_in_order(*starts: Callable[[], Awaitable[Any]]) -> List[Any]:
    """Run the steps concurrently but settle them as if they ran one after another.

    The results come back in argument order, and the error that propagates is the first
    step's in that order, not the first to fail in time. Once one step raises, the later
    steps are cancelled, since a serial run would never have started them.
    """
    tasks: List["asyncio.Future[Any]"] = []
    try:
        for start in starts:
            tasks.append(asyncio.ensure_future(start()))
        return [await task for task in tasks]
    finally:
        pending = [task for task in tasks if not task.done()]
        for task in pending:
            task.cancel()
        # Consume every outcome so a sibling's error is not reported as never retrieved.
        await asyncio.gather(*tasks, return_exceptions=True)


def _without_unready_mcp(
    resolved: List[ResolvedMCPServer], configs: List[Any], unready_slugs: Any
) -> List[ResolvedMCPServer]:
    """The resolved MCP servers minus the ones whose named server needs setup."""
    if not unready_slugs:
        return resolved
    left_out = {
        config.name
        for config in configs
        if readiness_checked(config) and config.connection.slug in unready_slugs
    }
    return [server for server in resolved if server.name not in left_out]


def _reference_id(references, name: str) -> Optional[str]:
    """The id of one entry in ``request.references``, whatever shape it arrived in.

    A reference is a ``Reference`` model or the raw dict it was parsed from, depending on the
    caller, so read both. The id is canonicalized as a UUID when it parses as one, so two
    families that name the same artifact in different spellings compare equal rather than
    reading as a disagreement.
    """
    reference = (references or {}).get(name)
    identifier = (
        reference.get("id")
        if isinstance(reference, dict)
        else getattr(reference, "id", None)
    )
    if not identifier:
        return None
    try:
        return str(UUID(str(identifier)))
    except (ValueError, AttributeError, TypeError):
        return str(identifier)


def _agent_artifact_id(run_context, references) -> Optional[str]:
    """The workflow artifact this run belongs to. That is what ``rename_agent`` renames.

    Prefer the run context: it is built from the RESOLVED tracing references, and it already
    normalizes the three artifact families a caller may send. A playground turn labels the
    artifact ``application``, a native workflow invocation labels it ``workflow``, and an
    evaluator labels it ``evaluator``; all three are workflow-backed and name the same row.
    Reading only ``workflow`` would report no name for every playground turn.

    The run context is not always populated. An inline-config run skips reference hydration,
    and a slug-only or parentless reference can leave no artifact id at all, so the request's
    own references are the fallback rather than only the bare-SDK case.

    Returns ``None`` for a run with no artifact at all, which reports no name. That is not
    the same as "a draft has no name": a saved artifact carries its name while its config is
    unsaved, and such a run is still a draft.

    Competing families decline rather than pick. A request that carries ``application=A`` and
    ``workflow=B`` names two different artifacts, and the family validator that would reject
    it runs only during reference hydration, which an inline-config run bypasses. Preferring
    one of them would put a name in the prompt that the run may not belong to, so an ambiguous
    identity reports no name at all.
    """
    found = {
        identifier
        for identifier in (
            _reference_id(references, name)
            for name in ("workflow", "application", "evaluator")
        )
        if identifier
    }
    # The ambiguity check runs FIRST, before the run context is consulted. The run context is
    # built from these same references and prefers the `workflow` family, so a request that
    # names two artifacts produces a run context holding one of them. Reading it first would
    # hand back the silent preference this check exists to refuse.
    if len(found) > 1:
        log.warning(
            "agent: the run names %d competing workflow artifacts; reporting no agent name",
            len(found),
        )
        return None
    artifact = getattr(getattr(run_context, "workflow", None), "artifact", None)
    identifier = getattr(artifact, "id", None)
    if identifier:
        return str(identifier)
    return next(iter(found), None)


def _check_harness_pre_resolve(model_ref: ModelRef, harness: Optional[str]) -> None:
    """The PRE-resolve half of the agent-layer capability check (design Concern 3b).

    The provider and connection mode are known from the config alone, so reject them before the
    vault resolve runs. The vault resolve itself is harness-agnostic; this guard (and the
    post-resolve deployment guard) is the only place the harness gates a credential, and it runs
    server-side so a direct API caller is checked too. An unset harness skips the check.
    """
    if not harness:
        return
    connection = model_ref.connection
    is_named = connection.mode == "agenta" and bool(
        connection.slug and connection.slug.strip()
    )
    provider = model_ref.provider
    # A named Agenta connection defers provider acceptance to the post-resolve pair check: the
    # vault record is authoritative for the family (a provider-less OpenAI-compatible custom
    # normalizes to ``openai``, and the model may even carry the connection slug as a placeholder
    # provider that no harness lists). Rejecting that untrusted pre-resolve string would block a
    # valid custom connection, so a named connection validates only its mode here.
    # The development mock is translated to a harness-native provider by the
    # gateway resolver. Let it reach that resolver; without mocks enabled, the
    # normal missing-connection error remains authoritative.
    if (
        provider
        and provider != "mock"
        and not is_named
        and not harness_allows_provider(harness, provider)
    ):
        raise UnsupportedProviderError(provider=provider, harness=harness)
    mode = connection.mode
    if not harness_allows_mode(harness, mode):
        raise UnsupportedConnectionModeError(mode=mode, harness=harness)


def _check_harness_post_resolve(
    resolved: ResolvedConnection, harness: Optional[str]
) -> None:
    """The POST-resolve half of the capability check: reject an unconsumable resolved pair.

    The resolved provider family and deployment surface are only known once the vault selects
    the secret (a slug-less ``agenta`` connection reveals its deployment there; a named custom
    connection normalizes its provider there), so the authoritative pair check runs after the
    resolve returns. ``harness_allows_pair`` gates the cross-product (design Decision 3): Pi
    consumes ``custom`` only with ``openai``, Claude only with ``anthropic``. Decompose the
    reject into the most specific error.
    """
    if not harness:
        return
    # Pi reaches Bedrock only through the LLM gateway, which relays its Anthropic Messages
    # calls; Pi has no client for Bedrock's own API.
    if (
        harness == "pi_core"
        and resolved.deployment == "bedrock"
        and resolved.gateway_credentials is None
    ):
        raise UnsupportedDeploymentError(
            deployment=resolved.deployment, harness=harness
        )
    if not harness_allows_pair(harness, resolved.provider, resolved.deployment):
        if not harness_allows_deployment(harness, resolved.deployment):
            raise UnsupportedDeploymentError(
                deployment=resolved.deployment, harness=harness
            )
        raise UnsupportedProviderError(provider=resolved.provider, harness=harness)


async def _default_resolve_session_connection(
    model_ref: ModelRef,
    context: RuntimeAuthContext,
    *,
    resolve_connection: ResolveConnectionFn = _default_resolve_connection,
) -> ResolvedConnection:
    """Resolve and capability-check one least-privilege connection for the run.

    Resolution failures are fail-closed. A caller that wants harness-owned authentication must
    select ``self_managed`` explicitly; a vault outage, missing key, invalid route, or ambiguous
    connection must never become an implicit runtime-provided fallback.
    """
    _check_harness_pre_resolve(model_ref, context.harness)
    resolved = await resolve_connection(model=model_ref, context=context)
    _check_harness_post_resolve(resolved, context.harness)
    return resolved


@dataclass
class AgentComposition:
    """Injectable composition seam; every field defaults to env/ambient-driven SDK behavior.

    The tracing-shaped fields (``trace_context`` / ``run_context`` / ``record_usage``) default
    to the ambient runtime captures in ``agents/tracing.py``: they read SDK-owned per-request
    state (the active span, the ``TracingContext`` ContextVar) at CALL time and degrade to
    ``None``/no-op when a run has no such state, so a bare ``agent_v0`` behaves correctly in
    any process without composition.

    ``resolve_session_connection`` defaults to the SAFE behavior (capability-gated +
    fail-closed connection resolve) rather than a bare fallback, so a composition-free
    ``agent_v0`` is not the permissive copy."""

    default_template: DefaultTemplateFn = field(default=_default_template)
    resolve_tools: ResolveToolsFn = field(default=_default_resolve_tools)
    resolve_mcp_servers: ResolveMCPFn = field(default=_default_resolve_mcp_servers)
    # The named MCP servers that need setup (missing, turned off, signed out): left out.
    unready_mcp_servers: UnreadyMCPFn = field(default=_platform_unready_mcp_servers)
    resolve_connection: ResolveConnectionFn = field(default=_default_resolve_connection)
    resolve_sandbox_credentials: ResolveSandboxCredentialsFn = field(
        default=_resolve_sandbox_credentials
    )
    # The per-turn session facts. Resolved here, never read off the wire: see
    # `agenta.sdk.agents.platform.session_context`.
    resolve_session_context: ResolveSessionContextFn = field(
        default=_default_resolve_session_context
    )
    # Which channel tools the agent's connected bots allow; added to every run.
    resolve_channel_tools: ResolveChannelToolsFn = field(
        default=_platform_channel_tools
    )
    # capability gating + fail-closed resolution policy; override to replace, not just add to.
    resolve_session_connection: Optional[ResolveSessionConnectionFn] = field(
        default=None
    )
    select_backend: SelectBackendFn = field(default=_default_select_backend)
    trace_context: TraceContextFn = field(default=ambient_trace_context)
    run_context: RunContextFn = field(default=ambient_run_context)
    record_usage: RecordUsageFn = field(default=ambient_record_usage)


def _agent_model_ref(agent_template: AgentTemplate) -> Optional[ModelRef]:
    if agent_template.model_ref is not None:
        return agent_template.model_ref
    if isinstance(agent_template.model, str) and agent_template.model.strip():
        return ModelRef.coerce(agent_template.model)
    return None


def _bind_workflow_span(
    record: Callable[[Any], None], span: Any
) -> Callable[[Any], None]:
    """Run a recorder (usage, sandbox) with the workflow span that was current at run start.

    They are written from the run's teardown, which on the streaming path runs after many pulls,
    possibly in another context where the workflow span is no longer current.
    """

    def _record_under_span(value: Any) -> None:
        with otel_trace.use_span(span, end_on_exit=False):
            record(value)

    return _record_under_span


def make_agent_handler(composition: Optional[AgentComposition] = None):
    """Build the `agent_v0`-shaped handler bound to `composition` (defaults if omitted)."""

    comp = composition or AgentComposition()

    async def _agent(
        request: WorkflowServiceRequest,
        inputs: Optional[Dict[str, Any]] = None,
        messages: Optional[List[Any]] = None,
        parameters: Optional[Dict] = None,
    ):
        flags = WorkflowInvokeRequestFlags(**(request.flags or {}))
        if flags.force:
            raise ForceNotSupportedV0Error()
        stream = flags.stream
        session_id = request.session_id
        # An agent turn is session-owned, so its id must pass the platform's session store,
        # whose charset is narrower than the SDK's tracing id. Without this the turn starts and
        # the runner's admission heartbeat gets a 422, which reaches the client as a 500.
        if session_id is not None and not _AGENT_SESSION_ID_RE.fullmatch(session_id):
            raise InvalidSessionIdV0Error(session_id)

        request_meta = request.meta or {}

        def _meta_string(name: str) -> Optional[str]:
            value = request_meta.get(name)
            return value.strip() if isinstance(value, str) and value.strip() else None

        # The execution id the runner runs this turn under. The API names it for a delivered or
        # resumed run; a fresh session turn (an idle admission answers without one) gets it here,
        # because the runner would otherwise mint it after the workflow span below is written.
        # A continuation (control_command_id) must carry the API's run_id: the runner refuses one
        # that has none, so the SDK does not mint it there.
        run_id = _meta_string("run_id")
        if run_id is None and session_id and not _meta_string("control_command_id"):
            run_id = str(uuid4())

        workflow_span = current_product_span()
        # The workflow span is the root of the turn's trace, so it carries the same session and
        # turn ids as the runner's spans. The normalizer's store_session runs before this span
        # opens, so it does not reach it. An approval resume is a new execution (run_id) of the
        # turn that paused (session_turn_id).
        span_turn_id = _meta_string("session_turn_id") or run_id
        if session_id:
            workflow_span.set_attribute("ag.session.id", session_id)
        if span_turn_id:
            workflow_span.set_attribute("ag.turn.id", span_turn_id)
        record_usage = _bind_workflow_span(comp.record_usage, workflow_span)
        record_sandbox = _bind_workflow_span(ambient_record_sandbox, workflow_span)

        params = parameters or {}
        agent_template = AgentTemplate.from_params(
            params, defaults=comp.default_template()
        )

        # SVC-1: select the backend BEFORE resolving. select_backend carries the sandbox gate
        # (a `local` run on a shared deployment is refused), and it reads only agent_template,
        # so a doomed request must not first pay for the tool/MCP/vault resolution below.
        harness = make_harness(
            agent_template.harness, Environment(comp.select_backend(agent_template))
        )

        msgs = to_messages(messages or (inputs or {}).get("messages") or [])
        workflow_id = _agent_artifact_id(comp.run_context(), request.references)

        # run_kind rides the wire on `request.meta`: a wire-supplied run_kind must not
        # be silently dropped, so it layers onto whatever run_context composition supplies.
        # Copy before setting so a shared/cached RunContext can't leak run_kind across requests.
        rc = comp.run_context()
        run_kind = (request.meta or {}).get("run_kind")
        if isinstance(run_kind, str) and run_kind:
            base = rc or RunContext()
            rc = base.model_copy(update={"run": RunContextRun(kind=run_kind)})

        async def _resolve_run_tools():
            # The agent-wide mode reaches the gateway permission compiler only here: an
            # ``inherit`` in a saved connection policy resolves against it, so a resolve that
            # does not carry it would compile a different policy than the run enforces.
            run_tools = await _with_channel_tools(
                comp.resolve_channel_tools,
                agent_template.tools,
                workflow_id=workflow_id,
            )
            resolved_tools = await comp.resolve_tools(
                run_tools,
                permission_default=agent_template.permission_default,
                session_id=session_id,
                # The session writes keep what these rules decide at the runner.
                permission_rules=wire_author_permission_rules(
                    agent_template.harness_permissions
                ),
                # A code tool whose custom secret is missing runs without it: only a
                # model item blocks a run (needs setup); the editor tags the secret.
                missing_secret_policy=MissingSecretPolicy.OMIT,
            )
            resolved_mcp = await comp.resolve_mcp_servers(
                agent_template.mcp_servers,
                tool_specs=resolved_tools.tool_specs,
            )
            return resolved_tools, resolved_mcp

        async def _resolve_run_connection() -> Optional[ResolvedConnection]:
            model_ref = _agent_model_ref(agent_template)
            if model_ref is None:
                return None
            ctx = RuntimeAuthContext(
                harness=agent_template.harness,
                backend=agent_template.sandbox,
                session_id=session_id,
                agent_id=workflow_id,
            )
            # Default is the gated+fail-closed resolve, bound to comp.resolve_connection
            # so an override of the plain resolver still flows through the capability check.
            resolve_session_connection = comp.resolve_session_connection or (
                lambda m, c: _default_resolve_session_connection(
                    m, c, resolve_connection=comp.resolve_connection
                )
            )
            try:
                return await resolve_session_connection(model_ref, ctx)
            except Exception as error:
                # A missing model item stops the run here, before a sandbox starts, with
                # one error the editor and the automations read (needs setup).
                needs = model_requirement_from_error(
                    error,
                    LlmReference.from_model_ref(
                        model_ref, harness=agent_template.harness
                    ),
                )
                if needs is None:
                    raise
                raise AgentNeedsSetupError([needs]) from error

        async def _unready_mcp_slugs():
            return await comp.unready_mcp_servers(agent_template.mcp_servers)

        async def _resolve_run_sandbox_credentials():
            # Needs the connection and the MCP servers: it rejects a binding they already own.
            (
                (resolved_tools, resolved_mcp),
                resolved_connection,
                unready_slugs,
            ) = await _await_in_order(
                _resolve_run_tools, _resolve_run_connection, _unready_mcp_slugs
            )
            resolved_mcp = _without_unready_mcp(
                resolved_mcp, agent_template.mcp_servers, unready_slugs
            )
            resolved_sandbox_credentials = await comp.resolve_sandbox_credentials(
                agent_template.sandbox_credentials,
                resolved_connection=resolved_connection,
                mcp_servers=resolved_mcp,
            )
            return (
                resolved_tools,
                resolved_mcp,
                resolved_connection,
                resolved_sandbox_credentials,
            )

        # The per-turn session facts. Resolved HERE, from the backend, and never read off
        # `request.meta`: the playground posts a turn straight to this service, so `meta` is
        # client input on the path the browser uses. A client must not be able to tell the
        # agent it is already named. The API stamps `meta.session_context` for the runs it
        # proxies; that stamp is deliberately ignored, because a service cannot tell it apart
        # from a forged one in its own request body.
        #
        # The tool chain, the connection and the session facts read nothing from each other,
        # so they share the wait instead of adding to it.
        (
            (
                resolved_tools,
                resolved_mcp,
                resolved_connection,
                resolved_sandbox_credentials,
            ),
            session_context,
        ) = await _await_in_order(
            _resolve_run_sandbox_credentials,
            lambda: _bounded_session_context(
                comp.resolve_session_context,
                session_id=session_id,
                workflow_id=_agent_artifact_id(rc, request.references),
            ),
        )

        # Seed a FRESH per-run redactor immediately after trusted resolution and before
        # transport, trace, event, error, or result sinks can observe an echoed credential.
        # The redactor is installed into the ambient context for exactly this run's scope —
        # the batch call below, or the returned stream's lifetime — and the prior redactor is
        # restored on exit (`redaction_context`), so sequential runs sharing one task/context
        # never accumulate each other's deny-set values and a finished run's secrets do not
        # linger in the ambient contextvar.
        redactor = seed_from_request(
            extra_values=[
                *(
                    credential.value
                    for credential in (
                        resolved_connection.credentials if resolved_connection else []
                    )
                    if not (
                        credential.binding.kind == "environment"
                        and is_non_secret_credential_locator(
                            credential.binding.name, credential.value
                        )
                    )
                ),
                *(
                    credential.value
                    for server in resolved_mcp
                    for credential in server.credentials
                ),
                # A connection's literal headers: the API returns them masked.
                *(
                    value
                    for server in resolved_mcp
                    for value in stored_values(server.headers)
                ),
                # A hosted subscription login is secret-bearing but rides its own block, not
                # `credentials`, so seed its tokens here or they stay loggable.
                *(
                    resolved_connection.subscription.secret_values()
                    if resolved_connection
                    and resolved_connection.subscription is not None
                    else []
                ),
                *(credential.value for credential in resolved_sandbox_credentials),
            ]
        )

        # Detached session coordination rides the generic workflow request metadata. Keep these
        # values out of harness configuration: they identify this delivery/execution only. In
        # particular, a durable approval retry repeats control_command_id while run_id names the
        # one fresh continuation execution the runner must admit at most once.
        session_config = SessionConfig(
            agent=agent_template,
            resolved_connection=resolved_connection,
            permission_default=agent_template.permission_default,
            trace=comp.trace_context(),
            run_context=rc,
            session_context=session_context,
            session_id=session_id,
            detached=bool(flags.detached),
            turn_id=run_id,
            session_turn_id=_meta_string("session_turn_id"),
            project_id=_meta_string("project_id"),
            control_command_id=_meta_string("control_command_id"),
            # POST-hydration: the normalizer hands the handler `request.data.parameters` AFTER
            # the resolver has hydrated references (or kept the caller's inline config), so this
            # is the config the turn actually runs — the thing a HITL gate must be resumable
            # under. Carried, redacted and capped at the wire (`utils/effective_config.py`).
            effective_parameters=parameters,
            # Dropped here, not in the resolver: the session facts resolve beside the tools.
            tool_specs=drop_person_only_tools(
                resolved_tools.tool_specs,
                session_context.origin if session_context else None,
            ),
            tool_callback=resolved_tools.tool_callback,
            # The private per-tool decisions for the agent's gateway connections. It must
            # reach the wire: an absent policy reads as deny at the runner, so a seam that
            # drops it fails as a silently tool-less agent rather than as an error.
            gateway_policy=resolved_tools.gateway_policy,
            mcp_servers=resolved_mcp,
            sandbox_credentials=resolved_sandbox_credentials,
        )

        if stream:
            return _stream_in_redaction_scope(
                redactor,
                agent_event_stream(
                    harness,
                    session_config,
                    msgs,
                    record_usage=record_usage,
                    record_sandbox=record_sandbox,
                ),
            )
        with redaction_context(redactor):
            return await agent_batch(
                harness,
                session_config,
                msgs,
                trim=flags.trim,
                record_usage=record_usage,
                record_sandbox=record_sandbox,
            )

    return _agent


async def _stream_in_redaction_scope(redactor: Redactor, events):
    """Iterate `events` with `redactor` installed as the ambient per-run redactor.

    An async generator frame shares its caller's context (PEP 567 gives generators no context
    of their own), so the install on first `__anext__` is visible to every sink that runs while
    a chunk is produced, and the `finally` inside `redaction_context` restores the caller's
    redactor once the stream is exhausted or closed — the same per-run boundary the batch path
    gets from wrapping `agent_batch`.
    """
    with redaction_context(redactor):
        async for event in events:
            yield event


async def agent_event_stream(
    harness,
    session_config,
    msgs,
    *,
    record_usage: RecordUsageFn = ambient_record_usage,
    record_sandbox: RecordSandboxFn = ambient_record_sandbox,
):
    """Run one streaming turn, yielding the live `{type, data}` agenta event wire."""
    await harness.setup()
    run = await harness.stream(session_config, msgs)
    error_streamed = False
    try:
        event_stop_reason: Optional[str] = None
        async for event in run:
            if event.type == "error":
                error_streamed = True
            if event.type == "done":
                event_stop_reason = (event.data or {}).get("stopReason")
            yield get_active_redactor().redact_json(
                {"type": event.type, "data": event.data}, sink="agent_event"
            )
        # The terminal result's stop_reason is authoritative: the runner's `done` event carries
        # no stopReason for a HITL pause (the engine settles paused-vs-ended after the event
        # stream closes, onto the terminal result only). When it disagrees with the streamed
        # `done`, append a corrective terminal `done` so the egress finish frame can prefer it —
        # the streaming analogue of agent_batch's `fold(events, stop_reason=result.stop_reason)`.
        try:
            terminal_stop_reason = run.result().stop_reason
        except Exception:  # result unavailable on a failed/aborted stream
            terminal_stop_reason = None
        if (
            terminal_stop_reason is not None
            and terminal_stop_reason != event_stop_reason
        ):
            yield {"type": "done", "data": {"stopReason": terminal_stop_reason}}
    except AgentRunFailed as exc:
        log.error("agent_event_stream: run failed", exc_info=True)
        span = otel_trace.get_current_span()
        if span.is_recording():
            span.set_status(otel_trace.Status(otel_trace.StatusCode.ERROR, exc.message))
        if not error_streamed:
            yield {
                "type": "error",
                "data": {
                    "message": sanitize_runner_error(exc),
                    "code": exc.failure_code,
                    "detail": exc.error_detail,
                },
            }
    finally:
        try:
            result = run.result()
            record_usage(result.usage)
            record_sandbox(result.sandbox)
        except Exception:  # result unavailable on a failed/aborted stream
            pass
        await harness.cleanup()


async def agent_batch(
    harness,
    session_config,
    msgs,
    *,
    trim: Optional[bool] = None,
    record_usage: RecordUsageFn = ambient_record_usage,
    record_sandbox: RecordSandboxFn = ambient_record_sandbox,
) -> Dict[str, Any]:
    """Drain the same stream, fold it into the real turn, trim when asked."""
    await harness.setup()
    events: List[Dict[str, Any]] = []
    try:
        run = await harness.stream(session_config, msgs)
        async for event in run:
            events.append(
                get_active_redactor().redact_json(
                    {"type": event.type, "data": event.data}, sink="agent_event"
                )
            )
        result = run.result()
    finally:
        await harness.cleanup()
    record_usage(result.usage)
    record_sandbox(result.sandbox)

    # The terminal result's stop_reason is authoritative: the runner's `done` event carries
    # no stopReason (the engine settles paused-vs-ended after the event stream closes).
    folded = fold(events, stop_reason=result.stop_reason)
    out_messages = folded["messages"]
    if trim:
        out_messages = trim_to_trailing_unit(out_messages)

    output: Dict[str, Any] = {"messages": out_messages}
    if folded.get("stop_reason") is not None:
        output["stop_reason"] = folded["stop_reason"]
    if folded.get("pending_interaction") is not None:
        output["pending_interaction"] = folded["pending_interaction"]
    return output


agent_v0 = make_agent_handler()
