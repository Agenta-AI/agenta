from contextlib import asynccontextmanager
import asyncio
import time
from pathlib import Path
from urllib.parse import urlsplit

from agenta.sdk.utils.net import log_egress_mode
from fastapi import Depends, FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from supertokens_python import get_all_cors_headers as get_all_supertokens_cors_headers
from supertokens_python.framework.fastapi import (
    get_middleware as get_supertokens_middleware,
)

from oss.src.dbs.redis.sessions.coordination import RedisSessionCoordination
from oss.src.core.sessions.commands.delivery import (
    deliver_continue_input,
    deliver_continue_interaction,
)
from oss.src.utils.logging import get_module_logger
from oss.src.utils.server_tracing import instrument_fastapi, setup_server_tracing
from oss.src.utils.helpers import (
    validate_platform_runtime_key,
    validate_private_port_keys,
    validate_run_credential_deadline,
    validate_required_env_vars,
    validate_unsandboxed_code_setting,
    warn_deprecated_env_vars,
)

# Engines
from entrypoints.access import bootstrap_access
from oss.src.core.access.service import get_access_service
from oss.src.core.sharing.admission import RunAdmission
from oss.src.core.sharing.service import get_sharing_service
from oss.src.core.memberships.service import get_memberships_service
from oss.src.dbs.postgres.secrets.data_keys import check_data_keys
from oss.src.dbs.postgres.shared.engine import (
    get_transactions_engine,
    get_analytics_engine,
)
from oss.src.dbs.redis.shared.engine import (
    get_cache_engine,
    get_streams_engine,
)
from oss.src.dbs.redis.sessions.watch import SessionsWatchPublisher

from oss.databases.postgres.migrations.core.utils import (
    check_for_new_migrations as check_for_new_core_migrations,
)
from oss.databases.postgres.migrations.tracing.utils import (
    check_for_new_migrations as check_for_new_tracing_migrations,
)

from oss.src.middlewares.auth import auth_middleware, require_admin
from oss.src.middlewares.analytics import analytics_middleware
from oss.src.middlewares.access_log import AccessLogMiddleware
from oss.src.middlewares.gzip import ConditionalGZipMiddleware
from oss.src.middlewares.openapi_schema import (
    OpenAPISchemaMiddleware,
    build_route_tables,
)
from oss.src.middlewares.prefix import ApiPrefixStripMiddleware
from oss.src.middlewares.streaming import StreamingPassthroughMiddleware
from oss.src.middlewares.private_port import ListenerDispatchMiddleware, PrivateApp
from oss.src.middlewares.supertokens_errors import (
    SuperTokensHTTPExceptionMiddleware,
    SuperTokensPassedMarker,
)
from oss.src.middlewares.request_guard import RequestTextGuardMiddleware

from oss.src.core.auth.supertokens.config import init_supertokens
from oss.src.core.auth.supertokens.overrides import drain_code_emails

# DBEs
from oss.src.dbs.postgres.workflows.dbes import (
    WorkflowArtifactDBE,
    WorkflowVariantDBE,
    WorkflowRevisionDBE,
)
from oss.src.dbs.postgres.environments.dbes import (
    EnvironmentArtifactDBE,
    EnvironmentVariantDBE,
    EnvironmentRevisionDBE,
)

# DAOs
from oss.src.dbs.postgres.secrets.dao import SecretsDAO
from oss.src.dbs.postgres.webhooks.dao import WebhooksDAO
from oss.src.dbs.postgres.events.dao import EventsDAO
from oss.src.dbs.postgres.git.dao import GitDAO
from oss.src.dbs.postgres.workflows.dao import WorkflowsDAO
from oss.src.dbs.postgres.folders.dao import FoldersDAO
from oss.src.dbs.postgres.service_accounts.dao import ServiceAccountsDAO

# Services
from oss.src.core.secrets.services import VaultService
from oss.src.core.secrets.claude_token import ClaudeTokenClient
from oss.src.core.secrets.subscription_login import SubscriptionLoginRunnerClient
from oss.src.core.secrets.subscription_service import SubscriptionLoginService
from oss.src.core.webhooks.service import WebhooksService
from oss.src.core.events.service import EventsService
from oss.src.core.sessions.records.service import RecordsService
from oss.src.core.folders.service import FoldersService
from oss.src.core.service_accounts.service import ServiceAccountsService
from oss.src.core.workflows.service import WorkflowsService
from oss.src.core.workflows.service import SimpleWorkflowsService
from oss.src.core.workflows.static_catalog import StaticWorkflowCatalog
from oss.src.core.environments.service import EnvironmentsService
from oss.src.core.embeds.service import EmbedsService
from oss.src.core.providers.service import ProviderProbeService

# Routers
from oss.src.apis.fastapi.vault.router import VaultRouter
from oss.src.apis.fastapi.providers.router import ProvidersRouter
from oss.src.apis.fastapi.webhooks.router import WebhooksRouter
from oss.src.apis.fastapi.auth.router import auth_router
from oss.src.apis.fastapi.folders.router import FoldersRouter
from oss.src.apis.fastapi.service_accounts.router import ServiceAccountsRouter
from oss.src.apis.fastapi.workflows.router import WorkflowsRouter
from oss.src.apis.fastapi.agent_templates.router import AgentTemplatesRouter
from oss.src.core.agent_templates.exporter import AgentTemplateExporter
from oss.src.apis.fastapi.skills.router import SkillsRouter
from oss.src.core.skills.service import SkillsService
from oss.src.core.skills.import_service import SkillImportService
from oss.src.apis.fastapi.workflows.router import SimpleWorkflowsRouter
from oss.src.apis.fastapi.sessions.router import SessionsRouter
from oss.src.apis.fastapi.sharing.router import SharingRouter
from oss.src.apis.fastapi.releases.router import ReleasesRouter
from oss.src.core.releases.service import ReleasesService
from oss.src.apis.fastapi.telemetry.router import TelemetryRouter
from oss.src.core.telemetry.service import (
    log_telemetry_status,
    schedule_install_ping,
    schedule_startup_event,
)


from oss.src.core.accounts.service import PlatformAdminAccountsService
from oss.src.apis.fastapi.accounts.router import PlatformAdminAccountsRouter
from oss.src.apis.fastapi.licenses.router import LicensesRouter
from oss.src.dbs.postgres.gateway.connections.dao import ConnectionsDAO
from oss.src.core.gateway.connections.providers.composio import (
    ComposioConnectionsAdapter,
)
from oss.src.core.gateway.connections.registry import ConnectionsGatewayRegistry
from oss.src.core.gateway.providers.composio.errors import composio_log_reason
from oss.src.core.gateway.providers.composio.projects import (
    ComposioOrganizationClient,
    ComposioProjects,
)
from oss.src.core.gateway.connections.service import ConnectionsService
from oss.src.core.gateway.catalog.providers.composio import ComposioCatalogAdapter
from oss.src.core.gateway.catalog.registry import CatalogGatewayRegistry
from oss.src.core.gateway.catalog.service import CatalogService
from oss.src.core.tools.providers.composio import ComposioToolsAdapter
from oss.src.core.tools.registry import ToolsGatewayRegistry
from oss.src.core.tools.service import ToolsService
from oss.src.core.tools.gate import GateReader
from oss.src.core.tools.session_writes import SessionWriteServices
from oss.src.apis.fastapi.tools.router import ToolsRouter
from oss.src.apis.fastapi.account_choices.router import AccountChoicesRouter
from oss.src.core.account_choices.lifecycle import AccountsLifecycle
from oss.src.core.account_choices.service import get_account_choices_service
from oss.src.dbs.postgres.triggers.dao import TriggersDAO
from oss.src.core.triggers.providers.composio import ComposioTriggersAdapter
from oss.src.core.triggers.registry import TriggersGatewayRegistry
from oss.src.core.triggers.service import TriggersService
from oss.src.apis.fastapi.triggers.router import TriggersRouter
from oss.src.tasks.asyncio.triggers.dispatcher import TriggersDispatcher
from oss.src.tasks.taskiq.triggers.worker import TriggersWorker
from oss.src.tasks.taskiq.shared.broker import ProducerOnlyRedisStreamBroker

# Gateway storage, services, management routers, and data-plane proxies.
from oss.src.dbs.postgres.gateways.llms.dao import LLMEndpointsDAO
from oss.src.dbs.postgres.gateways.mcps.dao import MCPEndpointsDAO
from oss.src.dbs.postgres.gateways.mcps.oauth_dao import MCPOAuthAttemptsDAO
from oss.src.core.gateways.policy.dtos import GatewayPlane
from oss.src.core.gateways.policy.resolution import SecretsResolver
from oss.src.core.gateways.policy.service import GatewayPolicyService
from oss.src.core.gateways.llms.registrar import LLMEndpointRegistrar
from oss.src.core.gateways.llms.registry import LLMUpstreamRegistry
from oss.src.core.gateways.llms.service import LLMGatewayService
from oss.src.core.gateways.llms.providers.mock.adapter import MockLLMAdapter
from oss.src.core.gateways.llms.providers.passthrough.adapter import (
    RelayLLMAdapter,
)
from oss.src.core.gateways.mcps.registry import MCPUpstreamRegistry
from oss.src.core.gateways.mcps.service import MCPGatewayService
from oss.src.core.gateways.mcps.providers.mock.adapter import (
    DeployableMockMCPAdapter,
    MockMCPAdapter,
)
from oss.src.core.gateways.mcps.providers.composio import ComposioMCPAdapter
from oss.src.core.gateways.mcps.providers.composio.standard import (
    StandardComposioMCPAdapter,
)
from oss.src.core.gateways.mcps.providers.http.adapter import HttpMCPAdapter
from oss.src.core.gateways.mcps.oauth.client import MCPOAuthClient
from oss.src.core.gateways.mcps.probe import MCPServerProbe
from oss.src.core.gateways.mcps.oauth.service import MCPOAuthConnectService
from oss.src.apis.fastapi.gateways.credentials_router import GatewayCredentialsRouter
from oss.src.apis.fastapi.gateways.llms.router import LLMGatewayRouter
from oss.src.apis.fastapi.gateways.llms.proxy import LLMGatewayProxy
from oss.src.apis.fastapi.gateways.mcps.router import MCPGatewayRouter
from oss.src.apis.fastapi.gateways.mcps.proxy import MCPGatewayProxy
from oss.src.apis.fastapi.gateways.mcps.oauth_router import MCPOAuthClientMetadataRouter

from oss.src.apis.fastapi.shared.utils import SupportHeadersMiddleware

from oss.src.dbs.postgres.channels.dao import ChannelsDAO
from oss.src.dbs.postgres.channels.identity_dao import ChannelIdentityDAO
from entrypoints.channel_adapters import build_channel_adapter_registry
from oss.src.core.channels.identity import ChannelIdentityService
from oss.src.core.channels.queue import ChannelSessionQueue
from oss.src.core.channels.service import ChannelsService
from oss.src.apis.fastapi.channels.ingress import ChannelsIngressRouter
from oss.src.apis.fastapi.channels.router import ChannelsRouter
from oss.src.apis.fastapi.channels.tools import ChannelToolsRouter
from oss.src.core.channels.tools.service import ChannelToolsService
from oss.src.core.channels.telegram_binding import TelegramBindingService
from oss.src.core.channels.adapters.telegram_hosted.capabilities import (
    fetch_telegram_hosted_capabilities,
)
from oss.src.dbs.postgres.channels.telegram_bind_dao import TelegramBindingDAO
from oss.src.tasks.asyncio.channels.inbox import InboxDispatcher
from oss.src.tasks.taskiq.channels.inbox_worker import ChannelsInboxWorker

from oss.src.dbs.postgres.mounts.dao import MountsDAO
from oss.src.core.mounts.service import MountsService
from oss.src.core.store.storage import ObjectStore
from oss.src.core.sessions.mounts.service import SessionMountsService
from entrypoints.session_attachments import attachment_limits
from oss.src.core.sessions.attachments.service import SessionAttachmentsService
from oss.src.dbs.postgres.sessions.attachments.dao import SessionAttachmentsDAO
from oss.src.tasks.asyncio.sessions.attachment_sweep import attachment_sweep_loop
from oss.src.apis.fastapi.mounts.router import MountsRouter

# Session streams
from oss.src.dbs.postgres.sessions.streams.dbes import SessionStreamDBE  # noqa: F401
from oss.src.dbs.postgres.sessions.streams.dao import SessionStreamsDAO
from oss.src.core.sessions.streams.service import SessionStreamsService
from oss.src.dbs.postgres.sessions.commands.dbes import SessionCommandDBE  # noqa: F401
from oss.src.dbs.postgres.sessions.commands.dao import SessionCommandsDAO
from oss.src.dbs.postgres.sessions.executions.dao import SessionExecutionsDAO
from oss.src.dbs.postgres.sessions.inputs.dbes import SessionInputDBE  # noqa: F401
from oss.src.dbs.postgres.sessions.inputs.dao import SessionInputsDAO
from oss.src.core.sessions.inputs.service import SessionInputsService
from oss.src.core.sessions.starts.service import SessionStartsService
from oss.src.core.agent_requirements.guard import ModelSetupGuard
from oss.src.core.agent_requirements.service import AgentRequirementsService
from oss.src.core.agent_templates.bindings import TemplateBindingResolver
from oss.src.core.agent_templates.catalog import AgentTemplateCatalog
from oss.src.core.agent_templates.compiler import TemplateCompiler
from oss.src.core.agent_templates.github import GitHubPackageStager
from oss.src.core.agent_templates.loader import AgentTemplateLoader
from oss.src.core.agent_templates.parser import TemplatePackageParser
from oss.src.core.agent_templates.sources import (
    InternalTemplateSourceResolver,
    SessionFileArchiveStager,
    StagedTemplateSourceResolver,
    TemplateSources,
    UploadArchiveStager,
)
from oss.src.core.agent_templates.validation import AgentTemplateValidator
from oss.src.core.sessions.commands.service import SessionCommandsService
from oss.src.dbs.http.sessions.control_delivery_direct import DirectControlDelivery
from oss.src.tasks.asyncio.sessions.orphan_sweep import orphan_sweep_loop
from oss.src.dbs.redis.shared.engine import get_lock_engine

from oss.src.dbs.postgres.sessions.turns.dbes import SessionTurnDBE  # noqa: F401
from oss.src.dbs.postgres.sessions.turns.dao import SessionTurnsDAO
from oss.src.core.sessions.turns.service import SessionTurnsService
from oss.src.core.sessions.context import make_session_context_resolver

# Interactions
from oss.src.dbs.postgres.sessions.interactions.dbes import SessionInteractionDBE  # noqa: F401
from oss.src.dbs.postgres.sessions.interactions.dao import SessionInteractionsDAO
from oss.src.core.sessions.interactions.service import SessionInteractionsService
from oss.src.core.sessions.service import SessionsService
from oss.src.tasks.asyncio.sessions.interactions_dispatcher import (
    InteractionsDispatcher,
)

# Records DAO (analytics DB)
from oss.src.dbs.postgres.sessions.records.dao import RecordsDAO


from oss.src.routers import (
    user_profile,
    projects_router,
    api_key_router,
    organization_router,
    workspace_router,
)
from oss.src.apis.fastapi.access.router import AccessRouter
from oss.src.apis.fastapi.services.router import ServicesRouter

from oss.src.utils.env import env
from oss.src.apis.fastapi.instances.models import InstanceOperationsResponse
from oss.src.apis.fastapi.instances.router import router as instance_router

_full_profile = env.agenta.api.profile == "full"
if _full_profile:
    import agenta as ag
    from oss.src.dbs.postgres.queries.dbes import (
        QueryArtifactDBE,
        QueryVariantDBE,
        QueryRevisionDBE,
    )
    from oss.src.dbs.postgres.testcases.dbes import (
        TestcaseBlobDBE,
    )
    from oss.src.dbs.postgres.testsets.dbes import (
        TestsetArtifactDBE,
        TestsetVariantDBE,
        TestsetRevisionDBE,
    )
    from oss.src.dbs.postgres.tracing.dao import TracingDAO
    from oss.src.dbs.postgres.blobs.dao import BlobsDAO
    from oss.src.dbs.postgres.evaluations.dao import EvaluationsDAO
    from oss.src.core.tracing.service import TracingService
    from oss.src.core.testcases.service import TestcasesService
    from oss.src.core.testsets.service import TestsetsService
    from oss.src.core.testsets.service import SimpleTestsetsService
    from oss.src.core.queries.service import QueriesService
    from oss.src.core.queries.service import SimpleQueriesService
    from oss.src.core.applications.service import ApplicationsService
    from oss.src.core.applications.service import SimpleApplicationsService
    from oss.src.core.evaluators.service import EvaluatorsService
    from oss.src.core.evaluators.service import SimpleEvaluatorsService
    from oss.src.core.environments.service import SimpleEnvironmentsService
    from oss.src.core.evaluations.service import EvaluationsService
    from oss.src.core.evaluations.service import SimpleEvaluationsService
    from oss.src.core.evaluations.service import SimpleQueuesService
    from oss.src.core.tracing.service import SimpleTracesService
    from oss.src.apis.fastapi.otlp.router import OTLPRouter
    from oss.src.apis.fastapi.tracing.router import TracingRouter
    from oss.src.apis.fastapi.tracing.router import TracesRouter
    from oss.src.apis.fastapi.tracing.router import SpansRouter
    from oss.src.apis.fastapi.testcases.router import TestcasesRouter
    from oss.src.apis.fastapi.testsets.router import TestsetsRouter
    from oss.src.apis.fastapi.testsets.router import SimpleTestsetsRouter
    from oss.src.apis.fastapi.queries.router import QueriesRouter
    from oss.src.apis.fastapi.queries.router import SimpleQueriesRouter
    from oss.src.apis.fastapi.applications.router import ApplicationsRouter
    from oss.src.apis.fastapi.applications.router import SimpleApplicationsRouter
    from oss.src.apis.fastapi.evaluators.router import EvaluatorsRouter
    from oss.src.apis.fastapi.evaluators.router import SimpleEvaluatorsRouter
    from oss.src.apis.fastapi.environments.router import EnvironmentsRouter
    from oss.src.apis.fastapi.environments.router import SimpleEnvironmentsRouter
    from oss.src.apis.fastapi.legacy_variants.router import LegacyVariantsRouter
    from oss.src.apis.fastapi.evaluations.router import EvaluationsRouter
    from oss.src.apis.fastapi.evaluations.router import SimpleEvaluationsRouter
    from oss.src.apis.fastapi.evaluations.router import SimpleQueuesRouter
    from oss.src.apis.fastapi.traces.router import SimpleTracesRouter
    from oss.src.apis.fastapi.annotations.router import AnnotationsRouter
    from oss.src.apis.fastapi.invocations.router import InvocationsRouter
    from oss.src.core.annotations.service import AnnotationsService
    from oss.src.core.annotations.general_fields import AnnotationGeneralFieldsService
    from oss.src.core.invocations.service import InvocationsService
    from oss.src.core.ai_services.service import AIServicesService
    from oss.src.apis.fastapi.ai_services.router import AIServicesRouter
    from oss.src.core.evaluations.runtime.broker import (
        build_evaluations_broker,
        build_evaluations_worker,
    )
    import oss.src.core.evaluations.tasks.run  # noqa: F401
    import oss.src.core.evaluations.tasks.processor  # noqa: F401


def _startup(message: str) -> None:
    # one structured line in the json format; the plain print is unchanged
    if env.agenta.logging.format == "json":
        get_module_logger(__name__).info(message)
    else:
        print(message)


_startup_t0 = time.perf_counter()
_startup("[STARTUP] imports completed, beginning initialization")

if _full_profile:
    _startup("[STARTUP] ag.init() starting")
    _t_ag_init = time.perf_counter()
    ag.init(
        api_url=env.agenta.api_url,
    )
    _startup(
        f"[STARTUP] ag.init() completed (+{time.perf_counter() - _t_ag_init:.3f}s)"
    )


# Before the engines, brokers and HTTP sessions below exist, so they get traced too.
setup_server_tracing("agenta-api")

_t_before_ee = time.perf_counter()
_startup("[STARTUP] EE module import starting")
import ee.src.main as ee  # type: ignore  # noqa: E402

_ee_elapsed = time.perf_counter() - _t_before_ee
_startup(f"[STARTUP] EE module import completed (+{_ee_elapsed:.3f}s)")


log = get_module_logger(__name__)

init_supertokens()
_st_elapsed = time.perf_counter() - _startup_t0
_startup(f"[STARTUP] init_supertokens completed (+{_st_elapsed:.3f}s)")


_STORE_BUCKET_RETRY_SECONDS = 5


async def _prepare_store_bucket() -> None:
    reason = None
    while True:
        try:
            await store.ensure_bucket(bucket=env.store.bucket)
            if reason:
                log.info("Store bucket is ready.")
            break
        except Exception as e:  # noqa: BLE001
            previous, reason = reason, getattr(e, "code", None) or type(e).__name__
            # The operator's key may not manage buckets, and asking again cannot change that.
            if reason == "AccessDenied":
                log.warning("Store bucket ensure failed: %s: %s", reason, e)
                break
            if reason != previous:
                log.warning(
                    "Store bucket ensure failed, trying again: %s: %s", reason, e
                )
        await asyncio.sleep(_STORE_BUCKET_RETRY_SECONDS)

    # Separate from the bucket ensure above: a store that cannot do versioning must
    # still serve mounts, so a failure here degrades recoverability, nothing else.
    try:
        applied = await store.ensure_version_retention(
            bucket=env.store.bucket,
            retention_days=env.store.version_retention_days,
        )
        if applied:
            log.info(
                "Store bucket versioning on; noncurrent versions kept %s days.",
                env.store.version_retention_days,
            )
    except Exception as e:  # noqa: BLE001
        log.warning("Store bucket version retention ensure failed: %s", e)


@asynccontextmanager
async def lifespan(*args, **kwargs):
    """
    Lifespan initializes the database engine and load the default llm services.

    Args:
        application: FastAPI application.
        cache: A boolean value that indicates whether to use the cached data or not.
    """

    warn_deprecated_env_vars()
    validate_required_env_vars()
    validate_platform_runtime_key()
    validate_private_port_keys()
    validate_run_credential_deadline()

    await check_for_new_core_migrations()
    await check_for_new_tracing_migrations()
    await check_data_keys(workload="api")
    from ee.src.core.licenses.cloud import validate_cloud_license  # noqa: PLC0415

    validate_cloud_license()
    validate_unsandboxed_code_setting()

    await log_telemetry_status()
    schedule_install_ping()
    log_egress_mode()
    schedule_startup_event()

    await _triggers_broker.startup()
    await _channels_inbox_broker.startup()

    # The store bucket is not lazily created; signed mounts need it to exist. A store that
    # is down does not block the API start: the task tries again until the store answers.
    _store_bucket_task = None
    if env.store.bucket and store.enabled:
        _store_bucket_task = asyncio.create_task(_prepare_store_bucket())

    # The execution watchdog. It needs the records plane to write the terminal outcome a
    # dead runner owed, and the watch publisher so an open browser sees the turn close.
    _orphan_sweep_task = asyncio.create_task(
        orphan_sweep_loop(
            _transactions_engine,
            _lock_engine,
            records_service=records_service,
            watch_publisher=_sessions_watch_publisher,
            commands_service=session_commands_service,
        )
    )

    _attachment_sweep_task = asyncio.create_task(
        attachment_sweep_loop(
            attachments_dao=session_attachments_dao,
            original_store=mounts_service,
            lock_engine=_lock_engine,
            pending_ttl_seconds=env.agenta.sessions.attachments.pending_ttl_seconds,
            unreferenced_ttl_seconds=env.agenta.sessions.attachments.unreferenced_ttl_seconds,
            sweep_interval_seconds=env.agenta.sessions.attachments.sweep_interval_seconds,
        )
    )
    _mark_connections_task = None
    if env.composio.enabled:
        if env.composio.project_per_organization:
            _mark_connections_task = asyncio.create_task(
                connections_service.mark_shared_connections_for_reconnect()
            )
        else:
            # Best-effort: ingestion re-resolves on demand if this fails.
            try:
                await triggers_service.ensure_webhook_registered()
            except Exception as e:  # noqa: BLE001
                log.warning(
                    "Composio trigger webhook registration failed at startup: %s",
                    composio_log_reason(e),
                )

    yield

    await drain_code_emails(timeout=10)

    background_tasks = [_orphan_sweep_task, _attachment_sweep_task]
    if _store_bucket_task is not None:
        background_tasks.append(_store_bucket_task)
    if _mark_connections_task is not None:
        background_tasks.append(_mark_connections_task)
    for task in background_tasks:
        task.cancel()
    await asyncio.gather(*background_tasks, return_exceptions=True)

    await _triggers_broker.shutdown()
    await _channels_inbox_broker.shutdown()

    for adapter in _composio_adapters.values():
        await adapter.close()

    for adapter in _composio_connections_adapters.values():
        await adapter.close()

    for adapter in _composio_triggers_adapters.values():
        await adapter.close()

    if composio_projects is not None:
        await composio_projects.close()

    await _transactions_engine.close()
    await _analytics_engine.close()
    await _streams_engine.close()


_OPENAPI_TAGS = [
    {
        "name": "Status",
        "description": "API server liveness and readiness status.",
    },
    # --
    {
        "name": "Organizations",
        "description": "Manage organizations, workspaces, SSO domains, and identity providers.",
    },
    {
        "name": "Workspaces",
        "description": "Manage workspaces within an organization and their members.",
    },
    {
        "name": "Projects",
        "description": "Manage projects within a workspace.",
    },
    # --
    {
        "name": "Users",
        "description": "User profile and account management — view profile, update username, reset password.",
    },
    # --
    {
        "name": "Keys",
        "description": "Create and revoke your personal API keys. A personal key acts as you.",
    },
    {
        "name": "Service Accounts",
        "description": "Service accounts of a project and their API keys. A service key acts as its service account, with the account's role.",
    },
    # --
    {
        "name": "Workflows",
        "description": "Workflow definitions — the runnable pipelines that back an application.",
    },
    {
        "name": "Applications",
        "description": "LLM applications — create, update, list, and delete apps.",
    },
    {
        "name": "Evaluators",
        "description": "Evaluator definitions — the metrics and judges used in evaluation runs.",
    },
    # --
    {
        "name": "Testsets",
        "description": "Test datasets — collections of input/output pairs used in evaluations.",
    },
    {
        "name": "Testcases",
        "description": "Individual test cases within a testset.",
    },
    # --
    {
        "name": "Queries",
        "description": "Saved query definitions used to filter and retrieve trace data.",
    },
    {
        "name": "Traces",
        "description": "Ingest and query traces, spans, and metrics from running applications.",
    },
    {
        "name": "Invocations",
        "description": "Run an application against a payload and capture the resulting trace.",
    },
    {
        "name": "Services",
        "description": "Invoke platform services through the API.",
    },
    {
        "name": "Annotations",
        "description": "Attach evaluator-style feedback to existing traces and spans.",
    },
    # --
    {
        "name": "Evaluations",
        "description": "Evaluation runs — execute evaluators against variants and testsets.",
    },
    # --
    {
        "name": "Environments",
        "description": "Deployment environments (e.g. production, staging) and their active variants.",
    },
    # --
    {
        "name": "Secrets",
        "description": "Manage provider credentials and secret values stored in the vault.",
    },
    # --
    {
        "name": "Tools",
        "description": "External tool connections and OAuth integrations available to applications.",
    },
    # --
    {
        "name": "Triggers",
        "description": "Inbound provider event triggers and their watchable event catalog.",
    },
    # --
    {
        "name": "Channels",
        "description": "Chat platform channels — connections, agents, spaces, grants, and the inbound event log.",
    },
    # --
    {
        "name": "Sessions",
        "description": "Agent sessions — runner coordination (invoke/cancel/steer/attach/detach/heartbeat/liveness), state persistence (durable SDK state and sandbox resume pointer), records, and streams.",
    },
    {
        "name": "Interactions",
        "description": "Human-in-the-loop interaction requests raised by running agents — approvals, inputs, and tool confirmations.",
    },
    # --
    {
        "name": "Folders",
        "description": "Organize applications and other resources into folder hierarchies.",
    },
    # --
    {
        "name": "Mounts",
        "description": "Durable object-store mounts for agent working directories.",
    },
    # --
    # {
    #     "name": "Events",
    #     "description": "Structured event ingestion for analytics and audit purposes.",
    # },
    {
        "name": "Webhooks",
        "description": "Register and manage webhooks that fire on platform events.",
    },
    # --
    {
        "name": "OpenTelemetry",
        "description": "OTLP-compatible endpoints for ingesting traces directly from OpenTelemetry-instrumented services.",
    },
    # --
    # Billing inserted here by EE (extend_app_schema)
    # --
    # --
    {
        "name": "Legacy",
        "description": "Stable legacy endpoints retained for existing integrations — not deprecated, but new integrations should prefer the canonical surface.",
    },
    # --
    {
        "name": "Deprecated",
        "description": "Deprecated endpoints kept for backwards compatibility — avoid in new integrations.",
    },
]

app = FastAPI(
    lifespan=lifespan,
    openapi_tags=_OPENAPI_TAGS,
    root_path="/api",
    docs_url="/docs" if env.agenta.api.docs_enabled else None,
    redoc_url="/redoc" if env.agenta.api.docs_enabled else None,
)
# MIDDLEWARE -------------------------------------------------------------------


# Register SupportHeadersMiddleware first so it ends up *innermost* —
# closest to the route handler, beneath all BaseHTTPMiddleware-style
# middlewares (auth, analytics, throttling). BaseHTTPMiddleware runs
# the downstream app in a child anyio task and does not propagate
# ContextVar mutations back to the outer task, so a support middleware
# placed above them would never see the handler's `support_ctx.set(...)`.
app.add_middleware(SupportHeadersMiddleware)
app.add_middleware(OpenAPISchemaMiddleware, api=app)

from ee.src.middlewares.throttling import throttling_middleware  # noqa: E402
from oss.src.middlewares.cost_limits import cost_limits_middleware  # noqa: E402

# Registered before throttling, so it runs after it: the plan's rate refuses first.
app.middleware("http")(cost_limits_middleware)
app.middleware("http")(throttling_middleware)

app.middleware("http")(auth_middleware)
app.middleware("http")(analytics_middleware)

app.add_middleware(
    StreamingPassthroughMiddleware,
    paths=("/services/invoke/", "/api/services/invoke/"),
)

app.add_middleware(
    ConditionalGZipMiddleware,
    excluded_prefixes=("/services/invoke/", "/api/services/invoke/"),
    minimum_size=1000,
    compresslevel=5,
)

# Added right before SuperTokens => sits inside it: marks the requests it lets through.
app.add_middleware(SuperTokensPassedMarker)
app.add_middleware(get_supertokens_middleware())
# Added right after SuperTokens => wraps it, inside CORS, so rejections keep CORS headers.
app.add_middleware(SuperTokensHTTPExceptionMiddleware)
# Inside CORS, outside the rest: a path or query string that cannot be a real address
# stops here, before authentication and routing.
app.add_middleware(RequestTextGuardMiddleware)


def _cors_origins(web_url: str) -> list[str]:
    origins = [
        "http://localhost:3000",
        "http://localhost:3001",
        "http://0.0.0.0:3000",
        "http://0.0.0.0:3001",
        "https://docs.agenta.ai",
        "https://agenta.ai",
    ]

    parsed_web_url = urlsplit(web_url)
    scheme = parsed_web_url.scheme.lower()
    host = parsed_web_url.hostname
    if scheme in ("http", "https") and host:
        if ":" in host:
            host = f"[{host}]"
        try:
            port = parsed_web_url.port
        except ValueError:
            port = None
        default_port = 443 if scheme == "https" else 80
        web_origin = f"{scheme}://{host}"
        if port and port != default_port:
            web_origin = f"{web_origin}:{port}"
        if web_origin not in origins:
            origins.append(web_origin)

    return origins


cors_origins = _cors_origins(env.agenta.web_url)

app.add_middleware(
    CORSMiddleware,
    allow_origins=cors_origins,
    allow_origin_regex=r"https://.*\.vercel\.app",
    allow_credentials=True,
    allow_methods=["*"],
    # `Idempotency-Key` rides on durable session writes (interaction answers, queued inputs);
    # without it every cross-origin client fails the preflight for those routes.
    # The HTML app bridge sends its folder scope token and conditional-write headers on mount
    # file requests; etags come back in the response body, so nothing extra is exposed.
    allow_headers=[
        "Content-Type",
        "Idempotency-Key",
        "X-Agenta-App-Scope",
        # The embed widget's credential. Only the web origin passes CORS, so a
        # request from another site carrying it still fails the preflight.
        "X-Agenta-Visitor-Key",
        "If-Match",
        "If-None-Match",
    ]
    + get_all_supertokens_cors_headers(),
)


# The middleware resolves trailing slashes against the route table instead, so no redirect
# is emitted: Starlette's would be built from the post-strip path and lose the /api prefix.
app.router.redirect_slashes = False

# Inside the prefix strip, which copies the scope: the router and the auth middleware
# write the route and the request state into the scope this middleware reads.
if env.agenta.logging.access_enabled:
    app.add_middleware(AccessLogMiddleware)

# Added last => outermost: normalizes the path before auth/routing see it.
_ROUTED_APP = app
app.add_middleware(ApiPrefixStripMiddleware, routes=lambda: _ROUTED_APP.routes)

app = ee.extend_main(app)

instrument_fastapi(app)

# DAOS -------------------------------------------------------------------------

_t_daos = time.perf_counter()
_startup("[STARTUP] DAO initialization starting")

# Instantiate engines at startup (lazy — they don't connect until first use)
_transactions_engine = get_transactions_engine()
_analytics_engine = get_analytics_engine()
_streams_engine = get_streams_engine()
_cache_engine = get_cache_engine()

secrets_dao = SecretsDAO(engine=_transactions_engine)
webhooks_dao = WebhooksDAO(engine=_transactions_engine)

if _full_profile:
    tracing_dao = TracingDAO(engine=_analytics_engine)
events_dao = EventsDAO(engine=_analytics_engine)
records_dao = RecordsDAO(engine=_analytics_engine)  # analytics DB

if _full_profile:
    testcases_dao = BlobsDAO(
        engine=_transactions_engine,
        BlobDBE=TestcaseBlobDBE,
    )

    testsets_dao = GitDAO(
        engine=_transactions_engine,
        ArtifactDBE=TestsetArtifactDBE,
        VariantDBE=TestsetVariantDBE,
        RevisionDBE=TestsetRevisionDBE,
    )

    queries_dao = GitDAO(
        engine=_transactions_engine,
        ArtifactDBE=QueryArtifactDBE,
        VariantDBE=QueryVariantDBE,
        RevisionDBE=QueryRevisionDBE,
    )

workflows_dao = WorkflowsDAO(
    engine=_transactions_engine,
    ArtifactDBE=WorkflowArtifactDBE,
    VariantDBE=WorkflowVariantDBE,
    RevisionDBE=WorkflowRevisionDBE,
)

environments_dao = GitDAO(
    engine=_transactions_engine,
    ArtifactDBE=EnvironmentArtifactDBE,
    VariantDBE=EnvironmentVariantDBE,
    RevisionDBE=EnvironmentRevisionDBE,
)

if _full_profile:
    evaluations_dao = EvaluationsDAO(engine=_transactions_engine)
folders_dao = FoldersDAO(engine=_transactions_engine)
session_streams_dao = SessionStreamsDAO(engine=_transactions_engine)
session_turns_dao = SessionTurnsDAO(engine=_transactions_engine)
session_commands_dao = SessionCommandsDAO(engine=_transactions_engine)
session_executions_dao = SessionExecutionsDAO(engine=_transactions_engine)
session_inputs_dao = SessionInputsDAO(engine=_transactions_engine)

connections_dao = ConnectionsDAO(engine=_transactions_engine)
mounts_dao = MountsDAO(engine=_transactions_engine)
session_attachments_dao = SessionAttachmentsDAO(engine=_transactions_engine)

# Built here rather than beside the other gateway wiring below: the vault holds the
# endpoint registrar, and the gateway service holds a resolver built over the vault, so the
# DAO has to exist before VaultService does.
llm_endpoints_dao = LLMEndpointsDAO(engine=_transactions_engine)

# SERVICES ---------------------------------------------------------------------

_t_daos_done = time.perf_counter() - _t_daos
_startup(f"[STARTUP] DAO initialization completed (+{_t_daos_done:.3f}s)")
_t_services = time.perf_counter()

# Membership and access first: every permission check goes through them.
bootstrap_access()

# The EE project limit of organization credentials reuses the RBAC entitlement (M5).
from ee.src.core.secrets.limits import EntitlementProjectLimits  # noqa: E402

_project_limits = EntitlementProjectLimits(
    rbac_entitlement=get_access_service().rbac_entitlement
)

vault_service = VaultService(
    secrets_dao=secrets_dao,
    llm_endpoint_registrar=LLMEndpointRegistrar(
        llm_endpoints_dao=llm_endpoints_dao,
    ),
    project_limits=_project_limits,
)

subscription_login_service = SubscriptionLoginService(
    vault_service=vault_service,
    runner_client=SubscriptionLoginRunnerClient(),
    claude_token_client=ClaudeTokenClient(),
)

provider_probe_service = ProviderProbeService()


webhooks_service = WebhooksService(
    webhooks_dao=webhooks_dao,
    vault_service=vault_service,
)


tracing_service = None
if _full_profile:
    tracing_service = TracingService(
        tracing_dao=tracing_dao,
    )

events_service = EventsService(
    events_dao=events_dao,
)

records_service = RecordsService(
    records_dao=records_dao,
    executions_dao=session_executions_dao,
)


if _full_profile:
    testcases_service = TestcasesService(
        testcases_dao=testcases_dao,
    )

    testsets_service = TestsetsService(
        testsets_dao=testsets_dao,
        testcases_service=testcases_service,
    )

    simple_testsets_service = SimpleTestsetsService(
        testsets_service=testsets_service,
    )

    queries_service = QueriesService(
        queries_dao=queries_dao,
        tracing_service=tracing_service,
    )

    simple_queries_service = SimpleQueriesService(
        queries_service=queries_service,
    )

folders_service = FoldersService(
    folders_dao=folders_dao,
)

_lock_engine = get_lock_engine()

# M3 live relay: lifecycle/interaction change notifications for the SSE watch
# endpoint, published fire-and-forget on the durable plane.
_sessions_watch_publisher = SessionsWatchPublisher()

session_streams_service = SessionStreamsService(
    streams_dao=session_streams_dao,
    coordination=RedisSessionCoordination(_lock_engine),
    watch_publisher=_sessions_watch_publisher,
)

session_turns_service = SessionTurnsService(
    turns_dao=session_turns_dao,
)

workflows_service = WorkflowsService(
    workflows_dao=workflows_dao,
    static_catalog=StaticWorkflowCatalog(),
    watch_publisher=_sessions_watch_publisher,
)

# Every run start and resume (the heartbeat first) checks the session and the agent.
run_admission = RunAdmission(
    access_service=get_access_service(),
    workflows_service=workflows_service,
)

environments_service = EnvironmentsService(
    environments_dao=environments_dao,
)

applications_service = None
evaluators_service = None
simple_traces_service = None
if _full_profile:
    applications_service = ApplicationsService(
        workflows_service=workflows_service,
    )

    simple_applications_service = SimpleApplicationsService(
        applications_service=applications_service,
    )

    evaluators_service = EvaluatorsService(
        workflows_service=workflows_service,
    )

embeds_service = EmbedsService(
    workflows_service=workflows_service,
    environments_service=environments_service,
    applications_service=applications_service,
    evaluators_service=evaluators_service,
)

# Inject cross-service dependencies
workflows_service.environments_service = environments_service
workflows_service.embeds_service = embeds_service
environments_service.embeds_service = embeds_service
if _full_profile:
    applications_service.embeds_service = embeds_service
    evaluators_service.embeds_service = embeds_service

    simple_evaluators_service = SimpleEvaluatorsService(
        evaluators_service=evaluators_service,
    )

    annotation_general_fields_service = AnnotationGeneralFieldsService(
        tracing_service=tracing_service,
        session_turns_service=session_turns_service,
    )

    simple_traces_service = SimpleTracesService(
        tracing_service=tracing_service,
        evaluators_service=evaluators_service,
        simple_evaluators_service=simple_evaluators_service,
        annotation_general_fields_service=annotation_general_fields_service,
    )

simple_workflows_service = SimpleWorkflowsService(
    workflows_service=workflows_service,
    lock_engine=_lock_engine,
)

if _full_profile:
    simple_environments_service = SimpleEnvironmentsService(
        environments_service=environments_service,
    )

    evaluations_service = EvaluationsService(
        evaluations_dao=evaluations_dao,
        tracing_service=tracing_service,
        queries_service=queries_service,
        testsets_service=testsets_service,
        evaluators_service=evaluators_service,
        # Sub-services the run slice processor needs; passing them lets the
        # service build its own RunSliceOperations (probe/populate/process).
        testcases_service=testcases_service,
        workflows_service=workflows_service,
        applications_service=applications_service,
    )

    # Producer side of the evaluations pipeline: enqueues onto queues:evaluations;
    # entrypoints/worker_queues.py consumes them.
    evaluations_worker = build_evaluations_worker(
        broker=build_evaluations_broker(
            consumer_group_name="api-evaluations-producer",
            producer_only=True,
        ),
        tracing_service=tracing_service,
        simple_evaluators_service=simple_evaluators_service,
        testsets_service=testsets_service,
        testcases_service=testcases_service,
        queries_service=queries_service,
        workflows_service=workflows_service,
        evaluations_service=evaluations_service,
    )

    simple_evaluations_service = SimpleEvaluationsService(
        testsets_service=testsets_service,
        queries_service=queries_service,
        applications_service=applications_service,
        evaluators_service=evaluators_service,
        evaluations_service=evaluations_service,
        evaluations_worker=evaluations_worker,
    )

    simple_queues_service = SimpleQueuesService(
        evaluators_service=evaluators_service,
        evaluations_service=evaluations_service,
        simple_evaluations_service=simple_evaluations_service,
    )

# Which Composio key each tenant call uses, and the checks before it. The stored project
# keys are read even without the organization key, so removing that key only stops new
# projects; connections already in an organization's project keep working.
composio_projects = (
    ComposioProjects(
        shared_api_key=env.composio.api_key,  # type: ignore[arg-type]  # guarded by .enabled
        api_url=env.composio.api_url,
        vault=vault_service,
        project_organization=lambda project_id: (
            get_access_service().project_organization_id(project_id=project_id)
        ),
        organization_client=(
            ComposioOrganizationClient(
                org_api_key=env.composio.org_api_key,  # type: ignore[arg-type]  # guarded
                api_url=env.composio.api_url,
                project_key_allowed_ips=env.composio.project_key_allowed_ips,
            )
            if env.composio.project_per_organization
            else None
        ),
    )
    if env.composio.enabled
    else None
)

# Connections adapter + service (owns gateway_connections; consumed by tools)
_composio_connections_adapters = {}
if composio_projects is not None:
    _composio_connections_adapters["composio"] = ComposioConnectionsAdapter(
        projects=composio_projects,
        api_url=env.composio.api_url,
    )

connections_adapter_registry = ConnectionsGatewayRegistry(
    adapters=_composio_connections_adapters,
)

connections_service = ConnectionsService(
    connections_dao=connections_dao,
    adapter_registry=connections_adapter_registry,
    project_per_organization=env.composio.project_per_organization,
)

# A person's own accounts in an organization end when they leave it, on both paths
# that remove a member.
get_memberships_service().set_member_removed_hook(
    AccountsLifecycle(
        vault_service=vault_service, connections_service=connections_service
    ).end_for_member
)

# Shared catalog adapter + service (providers + integrations; tools AND triggers)
_composio_catalog_adapters = {}
if env.composio.enabled:
    _composio_catalog_adapters["composio"] = ComposioCatalogAdapter(
        api_key=env.composio.api_key,  # type: ignore[arg-type]  # guarded by .enabled
        api_url=env.composio.api_url,
    )

catalog_adapter_registry = CatalogGatewayRegistry(
    adapters=_composio_catalog_adapters,
)

catalog_service = CatalogService(
    adapter_registry=catalog_adapter_registry,
)

# Tools adapter + service
_composio_adapters = {}
if composio_projects is not None:
    _composio_adapters["composio"] = ComposioToolsAdapter(
        api_key=env.composio.api_key,  # type: ignore[arg-type]  # guarded by .enabled
        projects=composio_projects,
        api_url=env.composio.api_url,
    )
else:
    log.warning("Composio not enabled — set COMPOSIO_API_KEY to activate gateway tools")

tools_adapter_registry = ToolsGatewayRegistry(
    adapters=_composio_adapters,
    unconfigured=({} if env.composio.enabled else {"composio": "COMPOSIO_API_KEY"}),
)

tools_service = ToolsService(
    connections_service=connections_service,
    catalog_service=catalog_service,
    adapter_registry=tools_adapter_registry,
)

# Triggers adapter + service
_composio_triggers_adapters = {}
if composio_projects is not None:
    _composio_triggers_adapters["composio"] = ComposioTriggersAdapter(
        api_key=env.composio.api_key,  # type: ignore[arg-type]  # guarded by .enabled
        projects=composio_projects,
        api_url=env.composio.api_url,
    )

triggers_adapter_registry = TriggersGatewayRegistry(
    adapters=_composio_triggers_adapters,
    unconfigured=({} if env.composio.enabled else {"composio": "COMPOSIO_API_KEY"}),
)

triggers_dao = TriggersDAO(engine=_transactions_engine)
# Archiving an agent pauses its triggers.
workflows_service.set_triggers_dao(triggers_dao)

interactions_dao = SessionInteractionsDAO(engine=_transactions_engine)

interactions_service = SessionInteractionsService(
    interactions_dao=interactions_dao,
    watch_publisher=_sessions_watch_publisher,
    records_service=records_service,
)

triggers_service = TriggersService(
    adapter_registry=triggers_adapter_registry,
    catalog_service=catalog_service,
    triggers_dao=triggers_dao,
    connections_service=connections_service,
    workflows_service=workflows_service,
    executions_dao=session_executions_dao,
    composio_projects=composio_projects,
)
connections_service.on_reconnected = triggers_service.restore_subscriptions


# Detached workflow start: hand the run to the runner and return on the started handshake
# (no awaiting the run). Shared by both detached consumers (triggers + interaction continuations).
async def _dispatch_detached_run(
    *, project_id, user_id, request, envelope, run_id=None
) -> str:
    result = await workflows_service.invoke_workflow_detached(
        project_id=project_id,
        user_id=user_id,
        request=request,
        envelope=envelope,
        run_id=run_id,
    )
    return result.run_id


_interactions_dispatcher = InteractionsDispatcher(
    workflows_service=workflows_service,
    interactions_service=interactions_service,
    run_admission=run_admission,
    records_service=records_service,
    # Read-only: the resume's reference fallback, for a gate row whose own `data.references` is
    # empty. Without it the invoke has nothing to resolve a service URL from.
    turns_service=session_turns_service,
    streams_service=session_streams_service,
    dispatch_fn=_dispatch_detached_run,
)

# Producer side of the inbound dispatch pipeline: the ingress route enqueues
# `triggers.dispatch` tasks here; entrypoints/worker_queues.py consumes them.
_triggers_broker = ProducerOnlyRedisStreamBroker(
    url=env.redis.uri_durable,
    queue_name="queues:triggers",
    consumer_group_name="api-triggers-producer",
    maxlen=100_000,
    approximate=True,
)

_triggers_dispatcher = TriggersDispatcher(
    triggers_dao=triggers_dao,
    session_claims_dao=session_streams_dao,
    workflows_service=workflows_service,
    run_admission=run_admission,
    dispatch_fn=_dispatch_detached_run,
)

_triggers_worker = TriggersWorker(
    broker=_triggers_broker,
    dispatcher=_triggers_dispatcher,
    triggers_dao=triggers_dao,
)

triggers_service.schedule_enqueuer = _triggers_worker

store = ObjectStore(
    endpoint_url=env.store.endpoint_url,
    access_key=env.store.access_key,
    secret_key=env.store.secret_key,
    region=env.store.region,
    sts_endpoint_url=env.store.sts_endpoint_url,
    signing_key=env.store.signing_key,
)

mounts_service = MountsService(
    mounts_dao=mounts_dao,
    mounts_store=store,
    bucket=env.store.bucket,
    namespace=env.store.namespace,
    workflows_service=workflows_service,
    lock_engine=_lock_engine,
)

session_mounts_service = SessionMountsService(
    mounts_service=mounts_service,
)

workflows_service.set_mount_lookup(mounts_service)

session_attachments_service = SessionAttachmentsService(
    attachments_dao=session_attachments_dao,
    original_store=mounts_service,
    limits=attachment_limits(),
)

_t_services_done = time.perf_counter() - _t_services
_startup(f"[STARTUP] Service initialization completed (+{_t_services_done:.3f}s)")
_t_routers = time.perf_counter()

# ROUTERS ----------------------------------------------------------------------

secrets = VaultRouter(
    vault_service=vault_service,
    subscription_login_service=subscription_login_service,
)

providers = ProvidersRouter(
    provider_probe_service=provider_probe_service,
    vault_service=vault_service,
)

webhooks = WebhooksRouter(
    webhooks_service=webhooks_service,
)

if _full_profile:
    otlp = OTLPRouter(
        tracing_service=tracing_service,
    )

    tracing = TracingRouter(
        tracing_service=tracing_service,
    )

    traces = TracesRouter(
        tracing_service=tracing_service,
        queries_service=queries_service,
    )

    spans = SpansRouter(
        tracing_service=tracing_service,
        queries_service=queries_service,
    )

    testcases = TestcasesRouter(
        testcases_service=testcases_service,
        testsets_service=testsets_service,
    )

    testsets = TestsetsRouter(
        testsets_service=testsets_service,
    )

    simple_testsets = SimpleTestsetsRouter(
        simple_testsets_service=simple_testsets_service,
    )

    queries = QueriesRouter(
        queries_service=queries_service,
    )

    simple_queries = SimpleQueriesRouter(
        simple_queries_service=simple_queries_service,
    )

    applications = ApplicationsRouter(
        applications_service=applications_service,
        environments_service=environments_service,
    )

    simple_applications = SimpleApplicationsRouter(
        simple_applications_service=simple_applications_service,
    )

folders = FoldersRouter(
    folders_service=folders_service,
)

service_accounts = ServiceAccountsRouter(
    service_accounts_service=ServiceAccountsService(
        service_accounts_dao=ServiceAccountsDAO(engine=_transactions_engine),
        access_service=get_access_service(),
    ),
)

workflows = WorkflowsRouter(
    workflows_service=workflows_service,
    environments_service=environments_service,
)

simple_workflows = SimpleWorkflowsRouter(
    simple_workflows_service=simple_workflows_service,
)

skills_service = SkillsService(
    workflows_service=workflows_service,
    simple_workflows_service=simple_workflows_service,
)

skill_import_service = SkillImportService(
    simple_workflows_service=simple_workflows_service,
)

skills = SkillsRouter(
    skills_service=skills_service,
    import_service=skill_import_service,
)

if _full_profile:
    evaluators = EvaluatorsRouter(
        evaluators_service=evaluators_service,
        environments_service=environments_service,
    )

    simple_evaluators = SimpleEvaluatorsRouter(
        simple_evaluators_service=simple_evaluators_service,
    )

    environments = EnvironmentsRouter(
        environments_service=environments_service,
    )

    simple_environments = SimpleEnvironmentsRouter(
        simple_environments_service=simple_environments_service,
    )

    legacy_variants = LegacyVariantsRouter(
        applications_service=applications_service,
        environments_service=environments_service,
    )

    evaluations = EvaluationsRouter(
        evaluations_service=evaluations_service,
        queries_service=queries_service,
    )

    simple_evaluations = SimpleEvaluationsRouter(
        simple_evaluations_service=simple_evaluations_service,
    )

    simple_queues = SimpleQueuesRouter(
        simple_queues_service=simple_queues_service,
    )

sessions_service = SessionsService(
    streams_service=session_streams_service,
    turns_service=session_turns_service,
    interactions_service=interactions_service,
    mounts_service=mounts_service,
    # Read-only, for the list's message preview — records themselves stay the records router's.
    records_service=records_service,
)

tools = ToolsRouter(
    tools_service=tools_service,
    run_admission=run_admission,
    workflows_service=workflows_service,
    tracing_service=tracing_service,
    mounts_service=mounts_service,
    sessions_service=sessions_service,
    gate_reader=GateReader(
        streams_dao=session_streams_dao,
        workflows_service=workflows_service,
    ),
)

triggers = TriggersRouter(
    triggers_service=triggers_service,
    dispatch_task=_triggers_worker.dispatch_trigger,
)

channels_adapter_registry = build_channel_adapter_registry()

channels_dao = ChannelsDAO(engine=_transactions_engine)

channels_service = ChannelsService(
    channels_dao=channels_dao,
    adapter_registry=channels_adapter_registry,
    vault_service=vault_service,
    # Resolves the agent a binding runs, so an active binding never names a private
    # agent.
    workflows_service=workflows_service,
)

channels_identity_dao = ChannelIdentityDAO(engine=_transactions_engine)

channels_identity_service = ChannelIdentityService(
    identity_dao=channels_identity_dao,
)

# The hosted (Agenta-owned) Telegram bot. Built only when the deployment has the
# shared bot configured; otherwise the ingress and the bind endpoint fall back
# to the custom-bot path and a 404. The binding service owns the one-time link
# and the chat-to-project map.
_telegram_binding_service = None
if env.channels.telegram.enabled:
    _telegram_binding_service = TelegramBindingService(
        store=TelegramBindingDAO(engine=_transactions_engine),
        bot_username=env.channels.telegram.bot_username or "",
        capabilities=fetch_telegram_hosted_capabilities(),
    )

# Producer side of the inbound chain: the ingress route enqueues
# `channels.inbox.dispatch` here; entrypoints/worker_queues.py consumes it.
_channels_inbox_broker = ProducerOnlyRedisStreamBroker(
    url=env.redis.uri_durable,
    queue_name="queues:channels-inbox",
    consumer_group_name="api-channels-inbox-producer",
    maxlen=100_000,
    approximate=True,
)


async def _respond_channel_interaction(
    *, project_id, user_id, interaction_id, answer, approved_by
):
    """A channel's approval answer goes to the turn that parked, like a click
    in the playground does; the continuation runs in the same session, under the
    asked run's envelope, with the installation as approver."""
    await _interactions_dispatcher.respond(
        project_id=project_id,
        user_id=user_id,
        interaction_id=interaction_id,
        answer=answer,
        approved_by=approved_by,
    )


# Durable session commands (Stop). The control-delivery adapter is chosen by one setting.
# `direct` posts the command to the runner's own /cancel over the hop that already carries hard
# kill; `long_poll` is not built yet, and naming it fails at boot rather than silently falling
# back to a transport the operator did not choose.
_control_adapter = (env.agenta.sessions.commands.adapter or "direct").strip().lower()
if _control_adapter != "direct":
    raise RuntimeError(
        f"AGENTA_SESSIONS_CONTROL_ADAPTER={_control_adapter!r} is not available in this build. "
        "Only 'direct' is implemented; the long-poll adapter is a later change."
    )

session_commands_service = SessionCommandsService(
    commands_dao=session_commands_dao,
    streams_service=session_streams_service,
    interactions_service=interactions_service,
    coordination=RedisSessionCoordination(_lock_engine),
    delivery=DirectControlDelivery(
        continue_interaction=lambda command: deliver_continue_interaction(
            command=command,
            interactions_dispatcher=_interactions_dispatcher,
        ),
        continue_input=lambda command: deliver_continue_input(
            command=command,
            workflows_service=workflows_service,
            run_admission=run_admission,
        ),
    ),
    executions_dao=session_executions_dao,
    inputs_dao=session_inputs_dao,
    streams_dao=session_streams_dao,
    turns_dao=session_turns_dao,
)

_channels_inbox_dispatcher = InboxDispatcher(
    channels_service=channels_service,
    run_admission=run_admission,
    attachments_service=session_attachments_service,
    respond_interaction_fn=_respond_channel_interaction,
    workflows_service=workflows_service,
    identity_service=channels_identity_service,
    commands_service=session_commands_service,
    session_queue=ChannelSessionQueue(
        inputs_service=SessionInputsService(
            inputs_dao=session_inputs_dao,
            streams_service=session_streams_service,
            executions_dao=session_executions_dao,
            interactions_dao=interactions_dao,
        ),
    ),
)

_channels_inbox_worker = ChannelsInboxWorker(
    broker=_channels_inbox_broker,
    dispatcher=_channels_inbox_dispatcher,
)

channels_service.inbox_dispatch_task = _channels_inbox_worker.dispatch_inbox_event

channels_ingress = ChannelsIngressRouter(
    channels_service=channels_service,
    adapter_registry=channels_adapter_registry,
    telegram_binding_service=_telegram_binding_service,
    records_service=records_service,
    attachments_service=session_attachments_service,
)

channels = ChannelsRouter(
    channels_service=channels_service,
    adapter_registry=channels_adapter_registry,
    telegram_binding_service=_telegram_binding_service,
)

channel_tools = ChannelToolsRouter(
    tools_service=ChannelToolsService(
        channels_service=channels_service,
        workflows_service=workflows_service,
        telegram_binding_service=_telegram_binding_service,
    ),
)

# Gateway storage and policy services. `llm_endpoints_dao` is built earlier, beside the
# other DAOs, because the vault's endpoint registrar takes it.
mcp_endpoints_dao = MCPEndpointsDAO(engine=_transactions_engine)

# One resolver per plane: only the LLM gateway answers an organization connection an
# agent names. Every other user of a resolver (the MCP gateway, the shared policy service)
# gets the project-only plane.
llm_secrets_resolver = SecretsResolver(
    vault_service=vault_service,
    plane=GatewayPlane.LLM,
)
mcp_secrets_resolver = SecretsResolver(
    vault_service=vault_service,
    plane=GatewayPlane.MCP,
)

# The wallet's side of the gateway seam, bound only in EE with the wallet on. Otherwise the
# policy service keeps its null ports: every call admitted, no usage handed off.
gateway_spend_admission = None
gateway_usage_sink = None
if env.wallets.enabled:
    from ee.src.core.access.entitlements.service import plan_for
    from ee.src.core.measurements.sink import MeasurementUsageSink
    from ee.src.core.wallets.admission import WalletSpendAdmission
    from ee.src.dbs.redis.wallets.streams import RedisMeasurementPublisher
    from ee.src.dbs.redis.wallets.turns import RedisSessionTurnHolds

    gateway_spend_admission = WalletSpendAdmission(
        wallet=ee.wallets_service,
        session_holds=RedisSessionTurnHolds(redis_client=_lock_engine),
        plan_for=plan_for,
    )
    gateway_usage_sink = MeasurementUsageSink(
        publisher=RedisMeasurementPublisher(redis_client=_streams_engine.get_redis())
    )

# Managed tool actions spend Agenta's own provider accounts, so they exist only where the
# wallet does. The only providers today are the mocks.
managed_mcp_adapter = None
if env.wallets.enabled and env.mock_gateways.enabled:
    from ee.src.core.measurements.tools import WalletManagedActionBilling
    from ee.src.dbs.redis.wallets.streams import RedisMeasurementPublisher
    from oss.src.core.gateways.mcps.providers.managed.adapter import ManagedMCPAdapter
    from oss.src.core.managed_tools.limits import RedisManagedActionRateLimiter
    from oss.src.core.managed_tools.mock.actions import MOCK_ACTIONS
    from oss.src.core.managed_tools.mock.providers import build_mock_providers
    from oss.src.core.managed_tools.registry import ManagedActionRegistry
    from oss.src.core.managed_tools.service import ManagedToolsService

    managed_mcp_adapter = ManagedMCPAdapter(
        managed_tools=ManagedToolsService(
            registry=ManagedActionRegistry(
                actions=MOCK_ACTIONS, providers=build_mock_providers()
            ),
            billing=WalletManagedActionBilling(
                wallet=ee.wallets_service,
                publisher=RedisMeasurementPublisher(
                    redis_client=_streams_engine.get_redis()
                ),
            ),
            rate_limiter=RedisManagedActionRateLimiter(),
        )
    )

gateway_policy_service = GatewayPolicyService(
    resolver=mcp_secrets_resolver,
    spend_admission=gateway_spend_admission,
    usage_sink=gateway_usage_sink,
)

llm_gateway_service = LLMGatewayService(
    llm_endpoints_dao=llm_endpoints_dao,
    policy=gateway_policy_service,
    resolver=llm_secrets_resolver,
    upstream_registry=LLMUpstreamRegistry(
        adapters={
            "relay": RelayLLMAdapter(),
            # Registered only under the development switch. Dispatch picks this adapter
            # from an endpoint's stored deployment kind and never consults the flag, so a
            # row persisted as `mock` would otherwise serve traffic on a process where
            # mocks are off. With it absent, that row raises `LLMAdapterNotFoundError`.
            **({"mock": MockLLMAdapter()} if env.mock_gateways.enabled else {}),
        }
    ),
)

mcp_oauth_attempts_dao = MCPOAuthAttemptsDAO(engine=_transactions_engine)

mcp_oauth_connect_service = MCPOAuthConnectService(
    vault_service=vault_service,
    client=MCPOAuthClient(),
    api_url=env.agenta.api_url,
    attempts_dao=mcp_oauth_attempts_dao,
    endpoints_dao=mcp_endpoints_dao,
)

mcp_gateway_service = MCPGatewayService(
    mcp_endpoints_dao=mcp_endpoints_dao,
    policy=gateway_policy_service,
    resolver=mcp_secrets_resolver,
    connections_service=connections_service,
    agenta_tools_router=tools,
    upstream_registry=MCPUpstreamRegistry(
        adapters={
            "http": HttpMCPAdapter(),
            # Same switch as the LLM plane above. The MCP service already refuses to list
            # or resolve a mock endpoint with the flag off, so this only removes the
            # registration that would make one dispatchable if any path reached it.
            **(
                {
                    "mock": MockMCPAdapter(),
                    "mock_http": DeployableMockMCPAdapter(),
                }
                if env.mock_gateways.enabled
                else {}
            ),
            "composio_standard": StandardComposioMCPAdapter(
                api_url=env.composio.api_url,
            ),
            **(
                {
                    "composio": ComposioMCPAdapter(
                        projects=composio_projects,
                        api_url=env.composio.api_url,
                    )
                }
                if composio_projects is not None
                else {}
            ),
        }
    ),
    # The stored grant is renewed on the data-plane path, and the connect service is what
    # holds the vault and the OAuth client that can spend a refresh token (OR55).
    oauth_refresher=mcp_oauth_connect_service,
    managed_tools=managed_mcp_adapter,
)

# The needs-setup check reads the vault, the LLM and MCP gateways and the app connections,
# so it is built once they exist and handed to the routes and services that use it.
agent_requirements_service = AgentRequirementsService(
    vault_service=vault_service,
    llm_gateway_service=llm_gateway_service,
    mcp_gateway_service=mcp_gateway_service,
    connections_service=connections_service,
    account_choices_service=get_account_choices_service(),
)
workflows.requirements_service = agent_requirements_service
needs_setup_guard = ModelSetupGuard(
    workflows_service=workflows_service,
    requirements_service=agent_requirements_service,
)
triggers_service.needs_setup_guard = needs_setup_guard
channels_service.needs_setup_guard = needs_setup_guard

gateway_credentials_router = GatewayCredentialsRouter()
llm_gateway_router = LLMGatewayRouter(llm_gateway_service=llm_gateway_service)
llm_gateway_proxy = LLMGatewayProxy(llm_gateway_service=llm_gateway_service)
mcp_server_probe = MCPServerProbe(
    oauth_client=MCPOAuthClient(),
    api_url=env.agenta.api_url,
)
mcp_gateway_router = MCPGatewayRouter(
    mcp_gateway_service=mcp_gateway_service,
    oauth_connect_service=mcp_oauth_connect_service,
    server_probe=mcp_server_probe,
)
mcp_gateway_proxy = MCPGatewayProxy(mcp_gateway_service=mcp_gateway_service)
mcp_oauth_client_metadata_router = MCPOAuthClientMetadataRouter()

if _full_profile:
    simple_traces = SimpleTracesRouter(
        simple_traces_service=simple_traces_service,
    )

    annotations_service = AnnotationsService(
        evaluators_service=evaluators_service,
        simple_evaluators_service=simple_evaluators_service,
        tracing_service=tracing_service,
        annotation_general_fields_service=annotation_general_fields_service,
    )
    annotations = AnnotationsRouter(
        annotations_service=annotations_service,
    )

    invocations_service = InvocationsService(
        applications_service=applications_service,
        simple_applications_service=simple_applications_service,
        tracing_service=tracing_service,
    )
    invocations = InvocationsRouter(
        invocations_service=invocations_service,
    )

mounts = MountsRouter(
    mounts_service=mounts_service,
    workflows_service=workflows_service,
)

# AI SERVICES ------------------------------------------------------------------

if _full_profile:
    ai_services_service = AIServicesService.from_env()
    ai_services = AIServicesRouter(
        ai_services_service=ai_services_service,
    )

# SESSIONS ---------------------------------------------------------------------
# Session header rename (name/description) lives on the streams router
# (PUT /sessions/streams/header) via streams_service.set_header.

session_inputs_service = SessionInputsService(
    inputs_dao=session_inputs_dao,
    interactions_dao=interactions_dao,
    streams_service=session_streams_service,
    executions_dao=session_executions_dao,
    continuation_resumer=session_commands_service.resume_recoverable_continuation,
)
session_starts_service = SessionStartsService(
    inputs_service=session_inputs_service,
    run_admission=run_admission,
    executions_dao=session_executions_dao,
    streams_dao=session_streams_dao,
    inputs_dao=session_inputs_dao,
    turns_dao=session_turns_dao,
    cancelled_by_steer=session_commands_service.cancelled_by_steer,
    workflows_service=workflows_service,
    coordination=RedisSessionCoordination(_lock_engine),
)
# A schedule's fire into an existing session puts its input on the session queue.
_triggers_dispatcher.session_starts_service = session_starts_service
# The session writes start child sessions and send them messages through the same
# queue, and create the still-running schedules through the triggers service.
tools.session_writes = SessionWriteServices(
    streams_dao=session_streams_dao,
    executions_dao=session_executions_dao,
    inputs_dao=session_inputs_dao,
    turns_dao=session_turns_dao,
    interactions_service=interactions_service,
    records_service=records_service,
    starts_service=session_starts_service,
    commands_service=session_commands_service,
    triggers_service=triggers_service,
    workflows_service=workflows_service,
)
agent_template_catalog_path = (
    Path(__file__).resolve().parents[1]
    / "oss"
    / "src"
    / "resources"
    / "agent_templates"
    / "catalog.json"
)
agent_template_sources = TemplateSources(
    internal=InternalTemplateSourceResolver(catalog_path=agent_template_catalog_path),
    staged=StagedTemplateSourceResolver(
        stagers={
            "upload": UploadArchiveStager(
                attachments_service=session_attachments_service,
            ),
            "session_file": SessionFileArchiveStager(mounts_service=mounts_service),
            "github": GitHubPackageStager(),
        }
    ),
)
agent_template_parser = TemplatePackageParser()
agent_template_loader = AgentTemplateLoader(
    source_resolver=agent_template_sources,
    package_parser=agent_template_parser,
    binding_resolver=TemplateBindingResolver(
        connections_service=connections_service,
        mcp_service=mcp_gateway_service,
    ),
    compiler=TemplateCompiler(),
    skills_service=skills_service,
    simple_workflows_service=simple_workflows_service,
    mounts_service=mounts_service,
    session_starts_service=session_starts_service,
    attachments_service=session_attachments_service,
)
agent_template_exporter = AgentTemplateExporter(
    workflows_service=workflows_service,
    triggers_service=triggers_service,
    mcp_service=mcp_gateway_service,
    connections_service=connections_service,
    mounts_service=mounts_service,
    package_parser=agent_template_parser,
)
tools.agent_template_exporter = agent_template_exporter
agent_templates = AgentTemplatesRouter(
    loader=agent_template_loader,
    catalog=AgentTemplateCatalog(catalog_path=agent_template_catalog_path),
    validator=AgentTemplateValidator(
        source_resolver=agent_template_sources,
        package_parser=agent_template_parser,
    ),
    exporter=agent_template_exporter,
)
workflows_service.set_session_continuation_resumer(
    session_commands_service.resume_recoverable_continuation
)
workflows_service.set_session_context_resolver(
    make_session_context_resolver(
        streams_service=session_streams_service,
        turns_service=session_turns_service,
    )
)

sessions = SessionsRouter(
    streams_service=session_streams_service,
    records_service=records_service,
    interactions_service=interactions_service,
    attachments_service=session_attachments_service,
    session_mounts_service=session_mounts_service,
    mounts_service=mounts_service,
    turns_service=session_turns_service,
    sessions_service=sessions_service,
    commands_service=session_commands_service,
    run_admission=run_admission,
    simple_traces_service=simple_traces_service,
    inputs_service=session_inputs_service,
)

sharing = SharingRouter(
    sharing_service=get_sharing_service(),
    memberships_service=get_memberships_service(),
    workflows_service=workflows_service,
    streams_service=session_streams_service,
)

releases = ReleasesRouter(
    releases_service=ReleasesService(),
)

# PLATFORM ADMIN ---------------------------------------------------------------

platform_admin_accounts_service = PlatformAdminAccountsService()
platform_admin_accounts = PlatformAdminAccountsRouter(
    accounts_service=platform_admin_accounts_service,
)

# MOUNTING ROUTERS TO APP ROUTES -----------------------------------------------

_t_mount_routers = time.perf_counter()

app.include_router(
    router=secrets.router,
    tags=["Secrets"],
)

app.include_router(
    router=providers.router,
    tags=["Secrets"],
)

# The probe is also reachable under the vault's legacy prefix, so a client that already
# addresses connections as /vault/v1/secrets/ can test one without switching base paths.
app.include_router(
    router=providers.router,
    prefix="/vault/v1",
    include_in_schema=False,
)

## DEPRECATED
app.include_router(
    router=secrets.router,
    prefix="/vault/v1",
    include_in_schema=False,
)
## DEPRECATED

app.include_router(
    router=webhooks.router,
    prefix="/webhooks",
    tags=["Webhooks"],
)

if _full_profile:
    app.include_router(
        router=otlp.router,
        prefix="/otlp/v1",
        tags=["OpenTelemetry"],
    )

app.include_router(
    router=auth_router,
    prefix="/auth",
    tags=["Access"],
)

if _full_profile:
    ## DEPRECATED
    app.include_router(
        router=tracing.router,
        prefix="/preview/tracing",
        tags=["Deprecated"],
        deprecated=True,
        include_in_schema=False,
    )
    ## DEPRECATED

    app.include_router(
        router=tracing.router,
        prefix="/tracing",
        tags=["Deprecated"],
        deprecated=True,
    )

    app.include_router(
        router=tracing.legacy_router,
        prefix="/tracing",
        tags=["Legacy"],
    )

    app.include_router(
        router=traces.router,
        prefix="/traces",
        tags=["Traces"],
    )

    app.include_router(
        router=traces.deprecated_router,
        prefix="/traces",
        tags=["Deprecated"],
    )

    app.include_router(
        router=traces.router,
        prefix="/preview/traces",
        tags=["Deprecated"],
        deprecated=True,
        include_in_schema=False,
    )

    app.include_router(
        router=spans.router,
        prefix="/spans",
        tags=["Traces"],
    )

    app.include_router(
        router=spans.router,
        prefix="/preview/spans",
        tags=["Deprecated"],
        deprecated=True,
        include_in_schema=False,
    )

    app.include_router(
        router=simple_traces.router,
        prefix="/simple/traces",
        tags=["Traces"],
    )

    app.include_router(
        router=simple_traces.router,
        prefix="/preview/simple/traces",
        tags=["Traces"],
        include_in_schema=False,
    )

    app.include_router(
        router=invocations.router,
        prefix="/invocations",
        tags=["Invocations"],
    )

    app.include_router(
        router=invocations.router,
        prefix="/preview/invocations",
        tags=["Invocations"],
        include_in_schema=False,
    )

    app.include_router(
        router=annotations.router,
        prefix="/annotations",
        tags=["Annotations"],
    )

    app.include_router(
        router=annotations.router,
        prefix="/preview/annotations",
        tags=["Annotations"],
        include_in_schema=False,
    )

    app.include_router(
        router=testcases.router,
        prefix="/testcases",
        tags=["Testcases"],
    )

    app.include_router(
        router=testcases.router,
        prefix="/preview/testcases",
        tags=["Testcases"],
        include_in_schema=False,
    )

    app.include_router(
        router=testsets.router,
        prefix="/testsets",
        tags=["Testsets"],
    )

    app.include_router(
        router=testsets.router,
        prefix="/preview/testsets",
        tags=["Testsets"],
        include_in_schema=False,
    )

    app.include_router(
        router=simple_testsets.router,
        prefix="/simple/testsets",
        tags=["Testsets"],
    )

    app.include_router(
        router=simple_testsets.router,
        prefix="/preview/simple/testsets",
        tags=["Testsets"],
        include_in_schema=False,
    )

    app.include_router(
        router=queries.router,
        prefix="/queries",
        tags=["Queries"],
    )

    app.include_router(
        router=queries.router,
        prefix="/preview/queries",
        tags=["Queries"],
        include_in_schema=False,
    )

    app.include_router(
        router=simple_queries.router,
        prefix="/simple/queries",
        tags=["Queries"],
    )

    app.include_router(
        router=simple_queries.router,
        prefix="/preview/simple/queries",
        tags=["Queries"],
        include_in_schema=False,
    )

app.include_router(
    router=folders.router,
    prefix="/folders",
    tags=["Folders"],
)

app.include_router(
    router=service_accounts.router,
    prefix="/service-accounts",
    tags=["Service Accounts"],
)

app.include_router(
    router=sessions.streams.router,
    tags=["Sessions"],
)

if _full_profile:
    app.include_router(
        router=applications.router,
        prefix="/applications",
        tags=["Applications"],
    )

    app.include_router(
        router=applications.router,
        prefix="/preview/applications",
        tags=["Applications"],
        include_in_schema=False,
    )

    app.include_router(
        router=simple_applications.router,
        prefix="/simple/applications",
        tags=["Applications"],
    )

    app.include_router(
        router=simple_applications.router,
        prefix="/preview/simple/applications",
        tags=["Applications"],
        include_in_schema=False,
    )

app.include_router(
    router=workflows.router,
    prefix="/workflows",
    tags=["Workflows"],
)

app.include_router(
    router=agent_templates.router,
    prefix="/agent-templates",
    tags=["Workflows"],
)

app.include_router(
    router=workflows.router,
    prefix="/preview/workflows",
    tags=["Workflows"],
    include_in_schema=False,
)

app.include_router(
    router=simple_workflows.router,
    prefix="/simple/workflows",
    tags=["Workflows"],
)

app.include_router(
    router=simple_workflows.router,
    prefix="/preview/simple/workflows",
    tags=["Workflows"],
    include_in_schema=False,
)

app.include_router(
    router=skills.router,
    prefix="/skills",
    tags=["Skills"],
)

app.include_router(
    router=skills.router,
    prefix="/preview/skills",
    tags=["Skills"],
    include_in_schema=False,
)

if _full_profile:
    app.include_router(
        router=ai_services.router,
        prefix="/ai/services",
        include_in_schema=False,
    )

    app.include_router(
        router=evaluators.router,
        prefix="/evaluators",
        tags=["Evaluators"],
    )

    app.include_router(
        router=evaluators.router,
        prefix="/preview/evaluators",
        tags=["Evaluators"],
        include_in_schema=False,
    )

    app.include_router(
        router=simple_evaluators.router,
        prefix="/simple/evaluators",
        tags=["Evaluators"],
    )

    app.include_router(
        router=simple_evaluators.router,
        prefix="/preview/simple/evaluators",
        tags=["Evaluators"],
        include_in_schema=False,
    )

    app.include_router(
        router=environments.router,
        prefix="/environments",
        tags=["Environments"],
    )

    app.include_router(
        router=environments.router,
        prefix="/preview/environments",
        tags=["Environments"],
        include_in_schema=False,
    )

    app.include_router(
        router=simple_environments.router,
        prefix="/simple/environments",
        tags=["Environments"],
    )

    app.include_router(
        router=simple_environments.router,
        prefix="/preview/simple/environments",
        tags=["Environments"],
        include_in_schema=False,
    )

    app.include_router(
        router=legacy_variants.router,
        prefix="/variants",
        tags=["Deprecated"],
    )

app.include_router(
    router=tools.router,
    prefix="/tools",
    tags=["Tools"],
)

account_choices = AccountChoicesRouter(
    account_choices_service=get_account_choices_service(),
    workflows_service=workflows_service,
)

app.include_router(
    router=account_choices.router,
    prefix="/account-choices",
    tags=["Account Choices"],
)

app.include_router(
    router=tools.router,
    prefix="/preview/tools",
    tags=["Tools"],
    include_in_schema=False,
)

app.include_router(
    router=triggers.router,
    prefix="/triggers",
    tags=["Triggers"],
)

app.include_router(
    router=triggers.router,
    prefix="/preview/triggers",
    tags=["Triggers"],
    include_in_schema=False,
)

# --- channels ---
# Ingress paths are literal per channel (/channels/slack/events/), never a path
# parameter: _PUBLIC_ENDPOINTS matches by prefix. The configuration router
# mounts under the same prefix and stays authenticated.
app.include_router(
    router=channels_ingress.router,
    prefix="/channels",
    tags=["Channels"],
)

app.include_router(
    router=channels_ingress.router,
    prefix="/preview/channels",
    tags=["Channels"],
    include_in_schema=False,
)

app.include_router(
    router=channels.router,
    prefix="/channels",
    tags=["Channels"],
)

app.include_router(
    router=channels.router,
    prefix="/preview/channels",
    tags=["Channels"],
    include_in_schema=False,
)

app.include_router(
    router=channel_tools.router,
    prefix="/channels",
    tags=["Channels"],
)

app.include_router(
    router=triggers.maintenance_router,
    prefix="/admin/triggers",
    dependencies=[Depends(require_admin)],
    tags=["Triggers", "Admin"],
    include_in_schema=False,
)

app.include_router(
    router=gateway_credentials_router.router,
    prefix="/gateways",
    tags=["Gateway"],
)
app.include_router(
    router=llm_gateway_router.router,
    prefix="/gateways/llms",
    tags=["Gateway: LLM"],
)
app.include_router(
    router=llm_gateway_proxy.router,
    prefix="/gateways/llms",
    include_in_schema=False,
)
app.include_router(
    router=mcp_gateway_router.router,
    prefix="/gateways/mcps",
    tags=["Gateway: MCP"],
)
app.include_router(
    router=mcp_gateway_proxy.router,
    prefix="/gateways/mcps",
    include_in_schema=False,
)
app.include_router(
    router=mcp_oauth_client_metadata_router.router,
    prefix="/gateways/mcps",
    include_in_schema=False,
)
app.include_router(
    router=mcp_gateway_router.maintenance_router,
    prefix="/admin/gateways",
    dependencies=[Depends(require_admin)],
    tags=["Gateway: MCP", "Admin"],
    include_in_schema=False,
)

app.include_router(
    router=sessions.interactions.router,
    prefix="/sessions/interactions",
    tags=["Sessions"],
)


if _full_profile:
    app.include_router(
        router=evaluations.maintenance_router,
        prefix="/admin/evaluations",
        dependencies=[Depends(require_admin)],
        tags=["Evaluations", "Admin"],
        include_in_schema=False,
    )

telemetry = TelemetryRouter()

app.include_router(
    router=telemetry.router,
    prefix="/instance",
    tags=["Instance"],
)

app.include_router(
    router=telemetry.maintenance_router,
    prefix="/admin/telemetry",
    dependencies=[Depends(require_admin)],
    tags=["Instance", "Admin"],
    include_in_schema=False,
)

if _full_profile:
    app.include_router(
        router=evaluations.router,
        prefix="/evaluations",
        tags=["Evaluations"],
    )

    app.include_router(
        router=evaluations.router,
        prefix="/preview/evaluations",
        tags=["Evaluations"],
        include_in_schema=False,
    )

    app.include_router(
        router=simple_evaluations.router,
        prefix="/simple/evaluations",
        tags=["Evaluations"],
    )

    app.include_router(
        router=simple_evaluations.router,
        prefix="/preview/simple/evaluations",
        tags=["Evaluations"],
        include_in_schema=False,
    )

    app.include_router(
        router=simple_queues.router,
        prefix="/simple/queues",
        tags=["Evaluations"],
    )

    app.include_router(
        router=simple_queues.router,
        prefix="/preview/simple/queues",
        tags=["Evaluations"],
        include_in_schema=False,
    )

app.include_router(
    router=mounts.router,
    prefix="/mounts",
    tags=["Mounts"],
)

app.include_router(
    router=sessions.attachments.router,
    prefix="/sessions",
    tags=["Sessions"],
)

app.include_router(
    router=sessions.mounts.router,
    prefix="/sessions",
    tags=["Sessions"],
)

app.include_router(
    router=sessions.records.router,
    prefix="/sessions/records",
    tags=["Sessions"],
)

app.include_router(
    router=sessions.turns.router,
    prefix="/sessions/turns",
    tags=["Sessions"],
)

if sessions.feedback is not None:
    app.include_router(
        router=sessions.feedback.router,
        prefix="/sessions",
        tags=["Sessions"],
    )

app.include_router(
    router=platform_admin_accounts.admin_router,
    prefix="/admin",
    dependencies=[Depends(require_admin)],
    tags=["Admin"],
    include_in_schema=False,
)

licenses = LicensesRouter()

app.include_router(
    router=licenses.router,
    prefix="/instance",
    tags=["Instance"],
)

app.include_router(
    router=sessions.root.router,
    tags=["Sessions"],
)

# After `root`, so the literal /sessions/<verb> routes always win a path match.
app.include_router(
    router=sessions.control.router,
    tags=["Sessions"],
)

# No prefix: the routes sit beside /workflows/{workflow_id} and /sessions/{session_id}.
app.include_router(
    router=sharing.router,
    tags=["Sharing"],
)

app.include_router(
    router=releases.router,
    prefix="/instance",
    tags=["Releases"],
)


app.include_router(instance_router, prefix="/instance", tags=["Instance"])


@app.get("/health", operation_id="health_check", tags=["Status"])
async def health_check():
    return {"status": "ok"}


@app.get("/.well-known/jwks.json", operation_id="store_jwks", tags=["Status"])
async def store_jwks():
    """Public JWKS the object store's OIDC IAM fetches to verify our web-identity tokens."""
    from oss.src.core.store import webidentity

    # Only the bundled store fetches this; other stores never trust our tokens.
    if not env.store.signing_key:
        raise HTTPException(status_code=404)
    return webidentity.jwks()


access_router = AccessRouter(workflows_service=workflows_service)
app.include_router(
    access_router.router,
    prefix="/access",
    tags=["Access"],
)

services_router = ServicesRouter(workflows_service=workflows_service)
app.include_router(
    services_router.router,
    prefix="/services",
    tags=["Services"],
)

app.include_router(
    projects_router.router,
    prefix="/projects",
    tags=["Projects"],
)

app.include_router(
    user_profile.router,
    prefix="/profile",
    tags=["Users"],
)

app.include_router(
    api_key_router.router,
    tags=["Keys"],
)

app.include_router(
    organization_router.router,
    prefix="/organizations",
    tags=["Organizations"],
)

app.include_router(
    workspace_router.router,
    prefix="/workspaces",
    tags=["Workspaces"],
)

# ------------------------------------------------------------------------------
_t_routers_done = time.perf_counter() - _t_routers
_startup(f"[STARTUP] Router initialization completed (+{_t_routers_done:.3f}s)")

_t_mount_routers_done = time.perf_counter() - _t_mount_routers
_startup(f"[STARTUP] Router mounting completed (+{_t_mount_routers_done:.3f}s)")

app = ee.extend_app_schema(app)

_operation_ids = build_route_tables(app, omit_unused_tags=not _full_profile)
app.state.instance_operations = InstanceOperationsResponse(
    count=len(_operation_ids), operations=_operation_ids
)

# THE PRIVATE PORT -------------------------------------------------------------

private_app = PrivateApp()

private_app.mount_admin_routes(platform_admin_accounts, "/admin")
private_app.mount_maintenance_routes(triggers, "/admin/triggers")
private_app.mount_maintenance_routes(mcp_gateway_router, "/admin/gateways")
if _full_profile:
    private_app.mount_maintenance_routes(evaluations, "/admin/evaluations")
private_app.mount_maintenance_routes(telemetry, "/admin/telemetry")
ee.mount_private_routes(private_app)

# Added last => outermost: picks the public or the private app before anything else.
app.add_middleware(ListenerDispatchMiddleware, private_app=private_app)

_total_startup = time.perf_counter() - _startup_t0
_startup(f"[STARTUP] module initialization completed in {_total_startup:.3f}s")
