"""
worker_queues - list-parameterized entrypoint hosting the TaskIQ queue
consumers (webhooks, triggers, interactions, evaluations, channels-inbox) in
one process.

Reads AGENTA_WORKER_QUEUES (subset of {webhooks, triggers, interactions,
evaluations, channels-inbox}); empty or unset selects all five. With
AGENTA_API_PROFILE=agent, evaluations is not available: the default leaves it out
and an explicit selection of it stops the process. Each selected broker keeps
its own queue_name/consumer_group_name/maxlen/retry config unchanged.

Why this bypasses taskiq.cli.worker.run.run_worker: run_worker's
ProcessManager forks a new OS process per broker (spawn on darwin) and
start_listen() creates its own event loop + installs its own SIGINT/SIGTERM
handlers — it is not awaitable and cannot be asyncio.gather'd alongside
siblings in this process. The actual per-broker unit of async work is
taskiq.receiver.Receiver.listen(finish_event), a plain coroutine; start_listen
awaits exactly that after all the process/signal/executor setup. This
entrypoint does that setup itself (once, for the whole process) and drives one
Receiver per selected broker as a sibling asyncio task. See
docs/design/workers-sprawl/specs.md for the full writeup.

When channels-inbox is selected, the process also runs the Discord socket loop
as a sibling task (oss/src/tasks/asyncio/channels/discord_socket.py).

Replaces the removed single-broker queue entrypoints; this is now the sole
queue-consumer entrypoint.
"""

import sys
import signal
import asyncio
from concurrent.futures import ThreadPoolExecutor
from functools import partial
from typing import List
from uuid import UUID, uuid4

from taskiq import AsyncBroker, TaskiqEvents
from taskiq.receiver import Receiver

from contextlib import suppress

from entrypoints.access import bootstrap_access
from oss.src.dbs.redis.sessions.coordination import RedisSessionCoordination
from oss.src.core.access.service import get_access_service
from oss.src.core.sharing.admission import RunAdmission
from oss.src.core.sessions.commands.delivery import (
    deliver_continue_input,
    deliver_continue_interaction,
)
from oss.src.utils import heartbeat
from taskiq.cli.worker.run import shutdown_broker

from oss.src.tasks.taskiq.shared.broker import (
    TrimOnAckRedisStreamBroker,
    prune_idle_consumers,
    stable_consumer_name,
)

from oss.src.core.embeds.service import EmbedsService
from oss.src.core.environments.service import EnvironmentsService
from oss.src.core.evaluations.runtime.broker import (
    build_evaluations_broker,
    build_evaluations_worker,
)
from oss.src.core.evaluations.runtime.locks import run_worker_heartbeat
from oss.src.core.evaluations.service import EvaluationsService
from oss.src.core.evaluators.service import EvaluatorsService, SimpleEvaluatorsService
from oss.src.core.queries.service import QueriesService
from oss.src.core.access.dtos import RunApproval
from oss.src.core.sessions.commands.service import SessionCommandsService
from oss.src.core.sessions.inputs.service import SessionInputsService
from oss.src.core.sessions.starts.service import SessionStartsService
from oss.src.core.sessions.context import make_session_context_resolver
from oss.src.core.sessions.interactions.service import SessionInteractionsService
from oss.src.core.sessions.records.service import RecordsService
from oss.src.core.sessions.streams.service import SessionStreamsService
from oss.src.core.sessions.turns.service import SessionTurnsService
from oss.src.core.testcases.service import TestcasesService
from oss.src.core.testsets.service import SimpleTestsetsService, TestsetsService
from oss.src.core.tracing.service import TracingService
from oss.src.core.workflows.service import WorkflowsService
from oss.src.core.workflows.static_catalog import StaticWorkflowCatalog
from oss.src.core.mounts.service import MountsService
from oss.src.dbs.postgres.secrets.data_keys import check_data_keys
from oss.src.dbs.postgres.mounts.dao import MountsDAO
from oss.src.dbs.postgres.blobs.dao import BlobsDAO
from oss.src.dbs.postgres.environments.dbes import (
    EnvironmentArtifactDBE,
    EnvironmentRevisionDBE,
    EnvironmentVariantDBE,
)
from oss.src.dbs.postgres.evaluations.dao import EvaluationsDAO
from oss.src.dbs.postgres.git.dao import GitDAO
from oss.src.dbs.postgres.workflows.dao import WorkflowsDAO
from oss.src.dbs.postgres.queries.dbes import (
    QueryArtifactDBE,
    QueryRevisionDBE,
    QueryVariantDBE,
)
from oss.src.core.secrets.services import VaultService
from oss.src.dbs.postgres.secrets.dao import SecretsDAO
from oss.src.dbs.postgres.sessions.commands.dao import SessionCommandsDAO
from oss.src.dbs.postgres.sessions.executions.dao import SessionExecutionsDAO
from oss.src.dbs.postgres.sessions.inputs.dao import SessionInputsDAO
from oss.src.dbs.http.sessions.control_delivery_direct import DirectControlDelivery
from oss.src.dbs.postgres.sessions.interactions.dao import SessionInteractionsDAO
from oss.src.dbs.postgres.sessions.records.dao import RecordsDAO
from oss.src.dbs.postgres.sessions.streams.dao import SessionStreamsDAO
from oss.src.dbs.postgres.sessions.turns.dao import SessionTurnsDAO
from oss.src.dbs.redis.sessions.watch import SessionsWatchPublisher
from oss.src.dbs.redis.shared.engine import get_lock_engine
from oss.src.dbs.postgres.shared.engine import (
    PROFILE_WORKER,
    get_analytics_engine,
    get_transactions_engine,
    set_pool_profile,
)
from oss.src.dbs.postgres.testcases.dbes import TestcaseBlobDBE
from oss.src.dbs.postgres.testsets.dbes import (
    TestsetArtifactDBE,
    TestsetRevisionDBE,
    TestsetVariantDBE,
)
from oss.src.dbs.postgres.triggers.dao import TriggersDAO
from oss.src.dbs.postgres.tracing.dao import TracingDAO
from oss.src.dbs.postgres.webhooks.dao import WebhooksDAO
from oss.src.dbs.postgres.workflows.dbes import (
    WorkflowArtifactDBE,
    WorkflowRevisionDBE,
    WorkflowVariantDBE,
)
from entrypoints.channel_adapters import build_channel_adapter_registry
from entrypoints.session_attachments import build_session_attachments_service
from oss.src.core.channels.identity import ChannelIdentityService
from oss.src.core.channels.queue import ChannelSessionQueue
from oss.src.core.channels.service import ChannelsService
from oss.src.core.channels.types import ChannelAnswerRefused
from oss.src.dbs.postgres.channels.dao import ChannelsDAO
from oss.src.dbs.postgres.channels.identity_dao import ChannelIdentityDAO
from oss.src.tasks.asyncio.channels.discord_socket import DiscordSocketLoop
from oss.src.tasks.asyncio.channels.inbox import InboxDispatcher
from oss.src.tasks.asyncio.sessions.interactions_dispatcher import (
    InteractionsDispatcher,
)
from oss.src.tasks.asyncio.triggers.dispatcher import TriggersDispatcher
from oss.src.tasks.taskiq.channels.inbox_worker import ChannelsInboxWorker
from oss.src.tasks.taskiq.sessions.interactions_worker import InteractionsWorker
from oss.src.tasks.taskiq.triggers.worker import TriggersWorker
from oss.src.tasks.taskiq.webhooks.broker import WebhooksRedisStreamBroker
from oss.src.tasks.taskiq.webhooks.worker import WebhooksWorker
from oss.src.utils.env import env
from oss.src.utils.helpers import validate_required_env_vars, warn_deprecated_env_vars
from oss.src.utils.logging import get_module_logger
from oss.src.utils.server_tracing import setup_server_tracing

from ee.src.core.access.entitlements.service import bootstrap_entitlements_services

import agenta as ag

log = get_module_logger(__name__)

AGENT_PROFILE = env.agenta.api.profile == "agent"

if not AGENT_PROFILE:
    ag.init(api_url=env.agenta.api_url)

setup_server_tracing("agenta-worker-queues")

ALL_QUEUES = (
    "webhooks",
    "triggers",
    "interactions",
    *(() if AGENT_PROFILE else ("evaluations",)),
    "channels-inbox",
)

MAXLEN_QUEUES_WEBHOOKS = 100_000
MAXLEN_QUEUES_TRIGGERS = 100_000
MAXLEN_QUEUES_INTERACTIONS = 100_000
MAXLEN_QUEUES_CHANNELS_INBOX = 100_000

_WORKER_ID = str(uuid4())
_worker_heartbeat_task: "asyncio.Task | None" = None
# The channels-inbox builder's service, with the dispatch task of the worker it
# builds. The Discord socket loop stores and enqueues through it.
_channels_inbox_service: "ChannelsService | None" = None


def _selected_queues() -> List[str]:
    selected = env.agenta.workers.queues
    if not selected:
        selected = list(ALL_QUEUES)
    unknown = set(selected) - set(ALL_QUEUES)
    if unknown:
        raise ValueError(
            f"AGENTA_WORKER_QUEUES has unknown entries: {sorted(unknown)}; "
            f"AGENTA_API_PROFILE={env.agenta.api.profile} expects a subset of "
            f"{ALL_QUEUES}"
        )
    return selected


def _install_mount_lookup(workflows_service: WorkflowsService) -> None:
    """Let a worker's ``WorkflowsService`` check and fill agent drives, as the API does."""
    workflows_service.set_mount_lookup(
        MountsService(mounts_dao=MountsDAO(), workflows_service=workflows_service)
    )


def _install_session_context_resolver(
    workflows_service: WorkflowsService,
    *,
    transactions_engine,
) -> None:
    """Give a worker's ``WorkflowsService`` the same session reads the API composition has.

    A queued approval resume and a trigger fire both run agent turns through
    ``invoke_workflow_detached``, so both need the session's name and the first-turn flag.
    Without this the prelude has no resolver and reports both facts as unknown, and the agent
    loses the two naming rules for every turn a worker drives.

    The streams service is built read-only here: this composition calls ``fetch_header`` only,
    and a worker that never edits a stream header needs no watch publisher.
    """
    workflows_service.set_session_context_resolver(
        make_session_context_resolver(
            streams_service=SessionStreamsService(
                streams_dao=SessionStreamsDAO(engine=transactions_engine),
                coordination=RedisSessionCoordination(get_lock_engine()),
            ),
            turns_service=SessionTurnsService(
                turns_dao=SessionTurnsDAO(engine=transactions_engine),
            ),
        )
    )


def _run_admission(workflows_service: WorkflowsService) -> RunAdmission:
    """The admission of every run this worker starts or resumes, over the worker's own
    `WorkflowsService` (one per builder). Built after `bootstrap_access()`."""

    return RunAdmission(
        access_service=get_access_service(),
        workflows_service=workflows_service,
    )


def _build_session_starts_service(
    *,
    workflows_service: WorkflowsService,
    run_admission: RunAdmission,
    transactions_engine,
    dispatch_fn,
) -> SessionStartsService:
    """The session queue the API composition has, for a worker that puts a server
    input into an existing session (a schedule's fire into a session). The commands
    service gives the recoverable-continuation check and the Stop-versus-Steer read, as
    in the API."""

    streams_dao = SessionStreamsDAO(engine=transactions_engine)
    streams_service = SessionStreamsService(
        streams_dao=streams_dao,
        coordination=RedisSessionCoordination(get_lock_engine()),
    )
    executions_dao = SessionExecutionsDAO(engine=transactions_engine)
    inputs_dao = SessionInputsDAO(engine=transactions_engine)
    interactions_dao = SessionInteractionsDAO(engine=transactions_engine)
    turns_dao = SessionTurnsDAO(engine=transactions_engine)
    turns_service = SessionTurnsService(turns_dao=turns_dao)
    interactions_dispatcher = InteractionsDispatcher(
        workflows_service=workflows_service,
        run_admission=run_admission,
        interactions_service=SessionInteractionsService(
            interactions_dao=interactions_dao,
            watch_publisher=SessionsWatchPublisher(),
        ),
        records_service=RecordsService(
            records_dao=RecordsDAO(engine=get_analytics_engine()),
        ),
        turns_service=turns_service,
        streams_service=streams_service,
        dispatch_fn=dispatch_fn,
    )
    commands_service = SessionCommandsService(
        commands_dao=SessionCommandsDAO(engine=transactions_engine),
        streams_service=streams_service,
        interactions_service=interactions_dispatcher.interactions_service,
        coordination=RedisSessionCoordination(get_lock_engine()),
        delivery=DirectControlDelivery(
            continue_interaction=lambda command: deliver_continue_interaction(
                command=command,
                interactions_dispatcher=interactions_dispatcher,
            ),
            continue_input=lambda command: deliver_continue_input(
                command=command,
                workflows_service=workflows_service,
                run_admission=run_admission,
            ),
        ),
        executions_dao=executions_dao,
        inputs_dao=inputs_dao,
        streams_dao=streams_dao,
        turns_dao=turns_dao,
    )
    return SessionStartsService(
        inputs_service=SessionInputsService(
            inputs_dao=inputs_dao,
            interactions_dao=interactions_dao,
            streams_service=streams_service,
            executions_dao=executions_dao,
            continuation_resumer=commands_service.resume_recoverable_continuation,
        ),
        run_admission=run_admission,
        executions_dao=executions_dao,
        streams_dao=streams_dao,
        inputs_dao=inputs_dao,
        turns_dao=turns_dao,
        cancelled_by_steer=commands_service.cancelled_by_steer,
        workflows_service=workflows_service,
        coordination=RedisSessionCoordination(get_lock_engine()),
    )


def _build_webhooks_broker() -> tuple[AsyncBroker, int]:
    broker = WebhooksRedisStreamBroker(
        url=env.redis.uri_durable,
        queue_name="queues:webhooks",
        consumer_group_name="worker-webhooks",
        consumer_name=stable_consumer_name("worker-webhooks"),
        maxlen=MAXLEN_QUEUES_WEBHOOKS,
        approximate=True,
    )
    WebhooksWorker(broker=broker, webhooks_dao=WebhooksDAO())
    return broker, 50  # max_async_tasks


def _build_triggers_broker() -> tuple[AsyncBroker, int]:
    broker = TrimOnAckRedisStreamBroker(
        url=env.redis.uri_durable,
        queue_name="queues:triggers",
        consumer_group_name="worker-triggers",
        consumer_name=stable_consumer_name("worker-triggers"),
        maxlen=MAXLEN_QUEUES_TRIGGERS,
        approximate=True,
    )

    transactions_engine = get_transactions_engine()
    triggers_dao = TriggersDAO(engine=transactions_engine)
    session_streams_dao = SessionStreamsDAO(engine=transactions_engine)
    workflows_dao = WorkflowsDAO(
        ArtifactDBE=WorkflowArtifactDBE,
        VariantDBE=WorkflowVariantDBE,
        RevisionDBE=WorkflowRevisionDBE,
    )
    environments_dao = GitDAO(
        ArtifactDBE=EnvironmentArtifactDBE,
        VariantDBE=EnvironmentVariantDBE,
        RevisionDBE=EnvironmentRevisionDBE,
    )
    workflows_service = WorkflowsService(
        workflows_dao=workflows_dao,
        static_catalog=StaticWorkflowCatalog(),
        watch_publisher=SessionsWatchPublisher(),
    )
    _install_mount_lookup(workflows_service)
    environments_service = EnvironmentsService(environments_dao=environments_dao)
    embeds_service = EmbedsService(
        workflows_service=workflows_service,
        environments_service=environments_service,
    )
    workflows_service.environments_service = environments_service
    workflows_service.embeds_service = embeds_service
    environments_service.embeds_service = embeds_service
    _install_session_context_resolver(
        workflows_service, transactions_engine=transactions_engine
    )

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

    # Detached, like the interactions worker. Invoking inline posts to the runner with a 60s
    # HTTP timeout, so any agent run longer than a minute raised a timeout — one whose string
    # is empty — and the delivery was written 500/failed with a blank error while the runner
    # carried on and finished the work. Every scheduled run of a real agent read as a failure.
    #
    # The delivery now settles at 202/dispatched. That is honest but incomplete: nothing writes
    # the run's terminal outcome afterwards, so a delivery stays "dispatched" for good. The
    # durable completion callback that would close it is still to come.
    run_admission = _run_admission(workflows_service)
    triggers_dispatcher = TriggersDispatcher(
        triggers_dao=triggers_dao,
        session_claims_dao=session_streams_dao,
        workflows_service=workflows_service,
        run_admission=run_admission,
        dispatch_fn=_dispatch_detached_run,
        session_starts_service=_build_session_starts_service(
            workflows_service=workflows_service,
            run_admission=run_admission,
            transactions_engine=transactions_engine,
            dispatch_fn=_dispatch_detached_run,
        ),
        session_streams_dao=session_streams_dao,
        session_inputs_dao=SessionInputsDAO(engine=transactions_engine),
        channels_dao=ChannelsDAO(engine=transactions_engine),
    )
    TriggersWorker(
        broker=broker, dispatcher=triggers_dispatcher, triggers_dao=triggers_dao
    )
    return broker, 50  # max_async_tasks


def _build_channels_service() -> ChannelsService:
    transactions_engine = get_transactions_engine()

    # Backfill needs the connection's credential decrypted, hence a vault.
    return ChannelsService(
        channels_dao=ChannelsDAO(engine=transactions_engine),
        adapter_registry=build_channel_adapter_registry(),
        vault_service=VaultService(secrets_dao=SecretsDAO()),
    )


async def respond_to_interaction(
    commands_service: SessionCommandsService,
    *,
    project_id: UUID,
    user_id: UUID,
    interaction_id: UUID,
    answer: dict,
    approved_by: RunApproval,
) -> bool:
    """A channel's answer to an approval, through the same atomic admission as the
    session approval endpoint. The interaction is the stable key across provider
    retries and two answers. True when the answer continues the run. Raises
    `ChannelAnswerRefused` when the run may not continue."""
    admission = await commands_service.respond_interaction(
        project_id=project_id,
        user_id=user_id,
        interaction_id=interaction_id,
        answer=answer,
        expected_execution_id=None,
        idempotency_key=f"channels:{interaction_id}",
        approved_by=approved_by,
    )
    if admission.refused:
        raise ChannelAnswerRefused(interaction_id=interaction_id)
    return admission.command is not None and not admission.replayed


def _build_channels_inbox_broker() -> tuple[AsyncBroker, int]:
    broker = TrimOnAckRedisStreamBroker(
        url=env.redis.uri_durable,
        queue_name="queues:channels-inbox",
        consumer_group_name="worker-channels-inbox",
        consumer_name=stable_consumer_name("worker-channels-inbox"),
        maxlen=MAXLEN_QUEUES_CHANNELS_INBOX,
        approximate=True,
    )

    transactions_engine = get_transactions_engine()
    workflows_dao = WorkflowsDAO(
        ArtifactDBE=WorkflowArtifactDBE,
        VariantDBE=WorkflowVariantDBE,
        RevisionDBE=WorkflowRevisionDBE,
    )
    environments_dao = GitDAO(
        ArtifactDBE=EnvironmentArtifactDBE,
        VariantDBE=EnvironmentVariantDBE,
        RevisionDBE=EnvironmentRevisionDBE,
    )
    workflows_service = WorkflowsService(
        workflows_dao=workflows_dao,
        static_catalog=StaticWorkflowCatalog(),
    )
    _install_mount_lookup(workflows_service)
    environments_service = EnvironmentsService(environments_dao=environments_dao)
    embeds_service = EmbedsService(
        workflows_service=workflows_service,
        environments_service=environments_service,
    )
    workflows_service.environments_service = environments_service
    workflows_service.embeds_service = embeds_service
    environments_service.embeds_service = embeds_service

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

    run_admission = _run_admission(workflows_service)

    # A channel's approval answer resumes the parked session the way a
    # playground click does: through the interactions dispatcher.
    interactions_dispatcher = InteractionsDispatcher(
        workflows_service=workflows_service,
        run_admission=run_admission,
        interactions_service=SessionInteractionsService(
            interactions_dao=SessionInteractionsDAO(engine=transactions_engine),
            watch_publisher=SessionsWatchPublisher(),
        ),
        records_service=RecordsService(
            records_dao=RecordsDAO(engine=get_analytics_engine()),
        ),
        # The same session reads the API composition gives its dispatcher: an
        # interaction without stored references resolves its workflow through
        # the turn and the stream header, or the resume has no service URL.
        turns_service=SessionTurnsService(
            turns_dao=SessionTurnsDAO(engine=transactions_engine),
        ),
        streams_service=SessionStreamsService(
            streams_dao=SessionStreamsDAO(engine=transactions_engine),
            coordination=RedisSessionCoordination(get_lock_engine()),
        ),
        dispatch_fn=_dispatch_detached_run,
    )

    commands_service = SessionCommandsService(
        commands_dao=SessionCommandsDAO(engine=transactions_engine),
        streams_service=interactions_dispatcher.streams_service,
        interactions_service=interactions_dispatcher.interactions_service,
        coordination=RedisSessionCoordination(get_lock_engine()),
        executions_dao=SessionExecutionsDAO(engine=transactions_engine),
        delivery=DirectControlDelivery(
            continue_interaction=lambda command: deliver_continue_interaction(
                command=command,
                interactions_dispatcher=interactions_dispatcher,
            ),
        ),
    )

    # A follow-up sent while the thread's turn runs joins the session queue,
    # as in the playground; the API promotes it when the running turn settles.
    session_queue = ChannelSessionQueue(
        inputs_service=SessionInputsService(
            inputs_dao=SessionInputsDAO(engine=transactions_engine),
            streams_service=interactions_dispatcher.streams_service,
            executions_dao=SessionExecutionsDAO(engine=transactions_engine),
            interactions_dao=SessionInteractionsDAO(engine=transactions_engine),
        ),
    )

    channels_service = _build_channels_service()
    dispatcher = InboxDispatcher(
        channels_service=channels_service,
        run_admission=run_admission,
        workflows_service=workflows_service,
        identity_service=ChannelIdentityService(
            identity_dao=ChannelIdentityDAO(engine=transactions_engine),
        ),
        respond_interaction_fn=partial(respond_to_interaction, commands_service),
        # `!stop` sends the same durable cancel as the Stop button.
        commands_service=commands_service,
        session_queue=session_queue,
        # Inbound images and documents (WhatsApp) reach the agent as session
        # attachments.
        attachments_service=build_session_attachments_service(
            workflows_service=workflows_service
        ),
    )
    worker = ChannelsInboxWorker(broker=broker, dispatcher=dispatcher)
    channels_service.inbox_dispatch_task = worker.dispatch_inbox_event
    global _channels_inbox_service
    _channels_inbox_service = channels_service
    return broker, 50  # max_async_tasks


def _build_interactions_broker() -> tuple[AsyncBroker, int]:
    broker = TrimOnAckRedisStreamBroker(
        url=env.redis.uri_durable,
        queue_name="queues:interactions",
        consumer_group_name="worker-interactions",
        consumer_name=stable_consumer_name("worker-interactions"),
        maxlen=MAXLEN_QUEUES_INTERACTIONS,
        approximate=True,
    )

    transactions_engine = get_transactions_engine()
    interactions_dao = SessionInteractionsDAO(engine=transactions_engine)
    workflows_dao = WorkflowsDAO(
        ArtifactDBE=WorkflowArtifactDBE,
        VariantDBE=WorkflowVariantDBE,
        RevisionDBE=WorkflowRevisionDBE,
    )
    environments_dao = GitDAO(
        ArtifactDBE=EnvironmentArtifactDBE,
        VariantDBE=EnvironmentVariantDBE,
        RevisionDBE=EnvironmentRevisionDBE,
    )
    workflows_service = WorkflowsService(
        workflows_dao=workflows_dao,
        static_catalog=StaticWorkflowCatalog(),
        watch_publisher=SessionsWatchPublisher(),
    )
    _install_mount_lookup(workflows_service)
    environments_service = EnvironmentsService(environments_dao=environments_dao)
    embeds_service = EmbedsService(
        workflows_service=workflows_service,
        environments_service=environments_service,
    )
    workflows_service.environments_service = environments_service
    workflows_service.embeds_service = embeds_service
    environments_service.embeds_service = embeds_service
    _install_session_context_resolver(
        workflows_service, transactions_engine=transactions_engine
    )

    interactions_service = SessionInteractionsService(
        interactions_dao=interactions_dao,
        # M3 live relay: approval resolutions land here (worker process), so this
        # composition publishes watch notifications too.
        watch_publisher=SessionsWatchPublisher(),
    )
    # Approval answers replay the session's durable records into the resume conversation;
    # records live on the analytics engine (same as the API composition in routers.py).
    records_service = RecordsService(
        records_dao=RecordsDAO(engine=get_analytics_engine()),
    )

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

    interactions_dispatcher = InteractionsDispatcher(
        workflows_service=workflows_service,
        interactions_service=interactions_service,
        run_admission=_run_admission(workflows_service),
        records_service=records_service,
        dispatch_fn=_dispatch_detached_run,
    )
    InteractionsWorker(broker=broker, dispatcher=interactions_dispatcher)
    return broker, 50  # max_async_tasks


def _build_evaluations_broker() -> tuple[AsyncBroker, int]:
    broker = build_evaluations_broker(consumer_group_name="worker-evaluations")

    tracing_dao = TracingDAO()
    testcases_dao = BlobsDAO(BlobDBE=TestcaseBlobDBE)
    queries_dao = GitDAO(
        ArtifactDBE=QueryArtifactDBE,
        VariantDBE=QueryVariantDBE,
        RevisionDBE=QueryRevisionDBE,
    )
    testsets_dao = GitDAO(
        ArtifactDBE=TestsetArtifactDBE,
        VariantDBE=TestsetVariantDBE,
        RevisionDBE=TestsetRevisionDBE,
    )
    workflows_dao = WorkflowsDAO(
        ArtifactDBE=WorkflowArtifactDBE,
        VariantDBE=WorkflowVariantDBE,
        RevisionDBE=WorkflowRevisionDBE,
    )
    environments_dao = GitDAO(
        ArtifactDBE=EnvironmentArtifactDBE,
        VariantDBE=EnvironmentVariantDBE,
        RevisionDBE=EnvironmentRevisionDBE,
    )
    evaluations_dao = EvaluationsDAO()

    tracing_service = TracingService(tracing_dao=tracing_dao)
    queries_service = QueriesService(queries_dao=queries_dao)
    testcases_service = TestcasesService(testcases_dao=testcases_dao)
    testsets_service = TestsetsService(
        testsets_dao=testsets_dao, testcases_service=testcases_service
    )
    SimpleTestsetsService(testsets_service=testsets_service)
    workflows_service = WorkflowsService(
        workflows_dao=workflows_dao,
        static_catalog=StaticWorkflowCatalog(),
        watch_publisher=SessionsWatchPublisher(),
    )
    _install_mount_lookup(workflows_service)
    environments_service = EnvironmentsService(environments_dao=environments_dao)
    embeds_service = EmbedsService(
        workflows_service=workflows_service,
        environments_service=environments_service,
    )
    workflows_service.environments_service = environments_service
    workflows_service.embeds_service = embeds_service
    environments_service.embeds_service = embeds_service
    evaluators_service = EvaluatorsService(workflows_service=workflows_service)
    simple_evaluators_service = SimpleEvaluatorsService(
        evaluators_service=evaluators_service
    )
    evaluations_service = EvaluationsService(
        evaluations_dao=evaluations_dao,
        tracing_service=tracing_service,
        queries_service=queries_service,
        testsets_service=testsets_service,
        evaluators_service=evaluators_service,
    )

    build_evaluations_worker(
        broker=broker,
        tracing_service=tracing_service,
        simple_evaluators_service=simple_evaluators_service,
        testsets_service=testsets_service,
        testcases_service=testcases_service,
        queries_service=queries_service,
        workflows_service=workflows_service,
        evaluations_service=evaluations_service,
    )

    @broker.on_event(TaskiqEvents.WORKER_STARTUP)
    async def _start_worker_heartbeat(state) -> None:
        global _worker_heartbeat_task
        _worker_heartbeat_task = asyncio.create_task(
            run_worker_heartbeat(worker_id=_WORKER_ID)
        )
        log.info("[EVAL] Worker heartbeat started", worker_id=_WORKER_ID)

    @broker.on_event(TaskiqEvents.WORKER_SHUTDOWN)
    async def _stop_worker_heartbeat(state) -> None:
        global _worker_heartbeat_task
        if _worker_heartbeat_task and not _worker_heartbeat_task.done():
            _worker_heartbeat_task.cancel()
            try:
                await _worker_heartbeat_task
            except asyncio.CancelledError:
                pass
        log.info("[EVAL] Worker heartbeat stopped", worker_id=_WORKER_ID)

    return broker, 10  # max_async_tasks


_BUILDERS = {
    "webhooks": _build_webhooks_broker,
    "triggers": _build_triggers_broker,
    "interactions": _build_interactions_broker,
    "evaluations": _build_evaluations_broker,
    "channels-inbox": _build_channels_inbox_broker,
}


async def _run_receiver(
    name: str, broker: AsyncBroker, max_async_tasks: int, shutdown: asyncio.Event
):
    # Mirrors start_listen()'s setup for a single broker, minus the
    # process-forking/signal-handling parts (done once for the whole
    # process by main_async, not per-broker).
    broker.is_worker_process = True

    removed = await prune_idle_consumers(
        url=env.redis.uri_durable,
        queue_name=broker.queue_name,
        consumer_group_name=broker.consumer_group_name,
        keep=broker.consumer_name,
    )
    if removed:
        log.info(f"[QUEUES] Pruned {removed} idle consumers on queue={name}")

    executor = ThreadPoolExecutor()
    try:
        receiver = Receiver(
            broker=broker,
            executor=executor,
            max_async_tasks=max_async_tasks,
        )
        log.info(f"[QUEUES] Listening on queue={name}")
        await receiver.listen(shutdown)
    finally:
        await shutdown_broker(broker, timeout=5)
        executor.shutdown(wait=False)


async def main_async() -> int:
    try:
        queues = _selected_queues()
        log.info("[QUEUES] Initializing worker-queues", selected=queues)

        warn_deprecated_env_vars()
        validate_required_env_vars()

        from ee.src.core.licenses.cloud import (  # noqa: PLC0415
            validate_cloud_license,
        )

        validate_cloud_license()
        await check_data_keys(workload="worker-queues")
        bootstrap_entitlements_services()

        bootstrap_access()

        shutdown_event = asyncio.Event()
        loop = asyncio.get_running_loop()
        for sig in (signal.SIGINT, signal.SIGTERM):
            loop.add_signal_handler(sig, shutdown_event.set)

        tasks = []
        for name in queues:
            broker, max_async_tasks = _BUILDERS[name]()
            tasks.append(_run_receiver(name, broker, max_async_tasks, shutdown_event))

        # Discord delivers only over its Gateway socket, so the process that
        # consumes channels-inbox also holds the Discord sockets, under one lock.
        if "channels-inbox" in queues:
            # Set by the channels-inbox builder, which ran in the loop above.
            assert _channels_inbox_service is not None
            sockets = DiscordSocketLoop(channels_service=_channels_inbox_service)
            tasks.append(sockets.run(shutdown_event))

        # taskiq owns the receive loop, so there is no per-turn place to report from
        # here as there is in the stream consumers. This sibling task reports on an
        # interval instead. It proves the event loop is still turning, which is what
        # catches a blocked loop; it does not prove tasks are being consumed. A no-op
        # unless AGENTA_HEARTBEAT_FILE is set.
        liveness = asyncio.create_task(heartbeat.ticker(name="worker-queues"))

        log.info("[QUEUES] Starting worker-queues", selected=queues)
        try:
            await asyncio.gather(*tasks)
        finally:
            liveness.cancel()
            with suppress(asyncio.CancelledError):
                await liveness

        return 0

    except Exception:
        log.error("[QUEUES] Fatal error", exc_info=True)
        return 1


def main() -> int:
    # Ahead of asyncio.run, because the first engine is built inside main_async
    # and keeps whichever profile is current when it is built.
    set_pool_profile(PROFILE_WORKER)

    try:
        return asyncio.run(main_async())
    except KeyboardInterrupt:
        log.info("[QUEUES] Shutdown requested")
        return 0
    except Exception:
        log.error("[QUEUES] Fatal error", exc_info=True)
        return 1


if __name__ == "__main__":
    sys.exit(main())
