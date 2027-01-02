"""
worker_streams - list-parameterized entrypoint hosting the stream consumer
loops (records, events, spans, sessions, and — EE only — measurements, debits)
in one process.

Reads AGENTA_WORKER_STREAMS (subset of ALL_STREAMS); empty or unset selects
every stream for the running edition. With AGENTA_API_PROFILE=agent, spans is not
available: the default leaves it out and an explicit selection of it stops the
process. Each selected loop keeps its own stream name, consumer group, and
StreamConsumer subclass unchanged (see
oss/src/tasks/asyncio/shared/consumer.py) — this entrypoint only decides which
loops share this process, via asyncio.gather.

`measurements`/`debits` are wallet streams (EE only, and only when
AGENTA_WALLETS_ENABLED is on): they are omitted from ALL_STREAMS entirely
otherwise, so an unset AGENTA_WORKER_STREAMS never tries to build a worker that
needs ee.* imports, and naming one explicitly while the wallet is off is
rejected rather than silently started.

Replaces the removed single-loop stream entrypoints; this is now the sole
stream-consumer entrypoint.
"""

import sys
import signal
import asyncio
from typing import List

from redis.asyncio import Redis

from oss.src.tasks.taskiq.shared.broker import (
    ProducerOnlyRedisStreamBroker,
    prune_idle_consumers,
)

from entrypoints.access import bootstrap_access
from entrypoints.channel_adapters import build_channel_adapter_registry
from entrypoints.session_child_updates import build_session_child_updates_service
from oss.src.core.channels.service import ChannelsService
from oss.src.core.events.service import EventsService
from oss.src.core.secrets.services import VaultService
from oss.src.core.sessions.interactions.service import SessionInteractionsService
from oss.src.core.sessions.records.service import RecordsService
from oss.src.core.sessions.records.streaming import (
    LIVE_FRAME_STREAM_NAME,
    RECORD_STREAM_NAME,
)
from oss.src.core.sessions.turns.service import SessionTurnsService
from oss.src.core.tracing.service import TracingService
from oss.src.dbs.postgres.secrets.data_keys import check_data_keys
from oss.src.dbs.postgres.channels.dao import ChannelsDAO
from oss.src.dbs.postgres.events.dao import EventsDAO
from oss.src.dbs.postgres.secrets.dao import SecretsDAO
from oss.src.dbs.postgres.sessions.interactions.dao import SessionInteractionsDAO
from oss.src.dbs.postgres.sessions.executions.dao import SessionExecutionsDAO
from oss.src.dbs.postgres.sessions.inputs.dao import SessionInputsDAO
from oss.src.dbs.postgres.sessions.records.dao import RecordsDAO
from oss.src.dbs.postgres.sessions.turns.dao import SessionTurnsDAO
from oss.src.dbs.postgres.shared.engine import (
    PROFILE_WORKER,
    get_analytics_engine,
    get_transactions_engine,
    set_pool_profile,
)
from oss.src.dbs.postgres.tracing.dao import TracingDAO
from oss.src.dbs.postgres.webhooks.dao import WebhooksDAO
from oss.src.dbs.redis.sessions.watch import SessionsWatchPublisher
from oss.src.dbs.redis.shared.engine import streams_client_options
from oss.src.tasks.asyncio.channels.outbox import (
    ChannelsOutboxStreamWorker,
    ChannelsOutboxWorker,
)
from oss.src.tasks.asyncio.events.worker import EventsWorker
from oss.src.tasks.asyncio.sessions.child_updates_worker import ChildUpdatesWorker
from oss.src.tasks.asyncio.sessions.records_worker import RecordsWorker
from oss.src.tasks.asyncio.sessions.streaming import (
    SESSION_TURN_ENDS_STREAM_NAME,
    SESSIONS_STREAM_NAME,
)
from oss.src.tasks.asyncio.shared.consumer import (
    StreamConsumer,
    run_consumers_until_shutdown,
)
from oss.src.tasks.asyncio.sessions.live_relay_worker import LiveRelayWorker
from oss.src.tasks.asyncio.tracing.worker import TracingWorker
from oss.src.tasks.asyncio.webhooks.dispatcher import WebhooksDispatcher
from oss.src.tasks.taskiq.webhooks.worker import WebhooksWorker
from oss.src.utils.env import env
from oss.src.utils.helpers import warn_deprecated_env_vars, validate_required_env_vars
from oss.src.utils.logging import get_module_logger
from oss.src.utils.server_tracing import setup_server_tracing

from ee.src.core.access.entitlements.service import bootstrap_entitlements_services
from ee.src.core.wallets.contracts import STREAM_DEBITS, STREAM_MEASUREMENTS
from ee.src.core.wallets.service import WalletsService
from ee.src.dbs.postgres.measurements.dao import MeasurementsDAO
from ee.src.dbs.postgres.wallets.dao import WalletsDAO
from ee.src.dbs.redis.wallets.streams import RedisDebitPublisher
from ee.src.tasks.asyncio.measurements.worker import MeasurementWorker
from ee.src.tasks.asyncio.wallets.worker import DebitWorker

log = get_module_logger(__name__)

AGENT_PROFILE = env.agenta.api.profile == "agent"

setup_server_tracing("agenta-worker-streams")

WALLET_STREAMS_ENABLED = env.wallets.enabled

ALL_STREAMS = (
    "records",
    "events",
    *(() if AGENT_PROFILE else ("spans",)),
    "sessions",
    *(("measurements", "debits") if WALLET_STREAMS_ENABLED else ()),
)

# Bound the stream so acked entries are trimmed; without this it grows unbounded.
MAXLEN_QUEUES_WEBHOOKS = 100_000


def _selected_streams() -> List[str]:
    selected = env.agenta.workers.streams
    if not selected:
        selected = list(ALL_STREAMS)
    unknown = set(selected) - set(ALL_STREAMS)
    if unknown:
        raise ValueError(
            f"AGENTA_WORKER_STREAMS has unknown entries: {sorted(unknown)}; "
            f"AGENTA_API_PROFILE={env.agenta.api.profile} expects a subset of "
            f"{ALL_STREAMS}"
        )
    return selected


async def _build_spans_worker(redis_client: Redis) -> StreamConsumer:
    return TracingWorker(
        service=TracingService(tracing_dao=TracingDAO()),
        redis_client=redis_client,
        stream_name="streams:spans",
        consumer_group="worker-spans",
        turns_service=SessionTurnsService(turns_dao=SessionTurnsDAO()),
    )


async def _build_records_worker(redis_client: Redis) -> StreamConsumer:
    watch_publisher = SessionsWatchPublisher(redis_client=redis_client)
    return RecordsWorker(
        service=RecordsService(
            records_dao=RecordsDAO(),
            executions_dao=SessionExecutionsDAO(),
            # The structured part of a child update, read from its input row.
            inputs_dao=SessionInputsDAO(),
        ),
        redis_client=redis_client,
        stream_name=RECORD_STREAM_NAME,
        consumer_group="worker-records",
        # M3 live relay: post-append change notifications on the durable plane,
        # reusing this process's durable connection.
        watch_publisher=watch_publisher,
        # The gate safety net: this loop sees every turn's terminal record, so it is where a
        # pending gate that outlived its turn gets cancelled, scoped to that turn's own gates
        # so a newer turn's live park is never in range.
        interactions_service=SessionInteractionsService(
            interactions_dao=SessionInteractionsDAO(),
            watch_publisher=watch_publisher,
        ),
        # Redelivery bound for records the Postgres write rejected.
        reclaim_min_idle_ms=env.agenta.sessions.records.reclaim_idle_ms,
        max_deliveries=env.agenta.sessions.records.max_deliveries,
    )


async def _build_live_relay_worker(redis_client: Redis) -> StreamConsumer:
    return LiveRelayWorker(
        redis_client=redis_client,
        stream_name=LIVE_FRAME_STREAM_NAME,
        consumer_group="worker-session-live-relay",
    )


async def _build_events_worker(redis_client: Redis) -> StreamConsumer:
    events_service = EventsService(events_dao=EventsDAO())

    # Webhook dispatch runs inside the events loop as its post-hook: this broker
    # only produces (.kiq), so it must not declare a consumer group it never
    # reads — that group sits at 0-0 and reports lag == XLEN forever.
    webhooks_dao = WebhooksDAO()
    broker = ProducerOnlyRedisStreamBroker(
        url=env.redis.uri_durable,
        queue_name="queues:webhooks",
        consumer_group_name="worker-events-webhooks-dispatcher",
        maxlen=MAXLEN_QUEUES_WEBHOOKS,
        approximate=True,
    )
    await broker.startup()

    webhooks_worker = WebhooksWorker(broker=broker, webhooks_dao=webhooks_dao)
    webhooks_dispatcher = WebhooksDispatcher(
        subscriptions_dao=webhooks_dao,
        deliver_task=webhooks_worker.deliver_event,
    )

    return EventsWorker(
        service=events_service,
        redis_client=redis_client,
        stream_name="streams:events",
        consumer_group="worker-events",
        webhooks_dispatcher=webhooks_dispatcher,
    )


async def _initialize_consumer(consumer: StreamConsumer) -> None:
    await consumer.create_consumer_group()
    removed = await prune_idle_consumers(
        url=env.redis.uri_durable,
        queue_name=consumer.stream_name,
        consumer_group_name=consumer.consumer_group,
        keep=consumer.consumer_name,
    )
    if removed:
        log.info(
            "[STREAMS] Pruned idle consumers",
            stream=consumer.stream_name,
            removed=removed,
        )


async def _build_sessions_worker(redis_client: Redis) -> StreamConsumer:
    transactions_engine = get_transactions_engine()

    # Outbox posts/edits need the connection's credential decrypted, hence a vault.
    channels_service = ChannelsService(
        channels_dao=ChannelsDAO(engine=transactions_engine),
        adapter_registry=build_channel_adapter_registry(),
        vault_service=VaultService(secrets_dao=SecretsDAO()),
    )

    outbox = ChannelsOutboxWorker(
        channels_service=channels_service,
        turns_service=SessionTurnsService(
            turns_dao=SessionTurnsDAO(engine=transactions_engine)
        ),
        records_service=RecordsService(
            records_dao=RecordsDAO(engine=get_analytics_engine())
        ),
        executions_dao=SessionExecutionsDAO(engine=transactions_engine),
        inputs_dao=SessionInputsDAO(engine=transactions_engine),
        # resolves an approval card's real SessionInteraction row id, which the
        # sessions respond path answers by
        interactions_service=SessionInteractionsService(
            interactions_dao=SessionInteractionsDAO(engine=transactions_engine),
        ),
    )

    return ChannelsOutboxStreamWorker(
        outbox=outbox,
        redis_client=redis_client,
        stream_name=SESSIONS_STREAM_NAME,
        consumer_group="worker-sessions-channels-outbox",
    )


async def _build_child_updates_worker(redis_client: Redis) -> StreamConsumer:
    return ChildUpdatesWorker(
        service=build_session_child_updates_service(),
        redis_client=redis_client,
        stream_name=SESSION_TURN_ENDS_STREAM_NAME,
    )


async def _build_measurements_worker(redis_client: Redis) -> StreamConsumer:
    return MeasurementWorker(
        measurements_dao=MeasurementsDAO(),
        debit_publisher=RedisDebitPublisher(redis_client=redis_client),
        redis_client=redis_client,
        stream_name=STREAM_MEASUREMENTS,
        consumer_group="worker-measurements",
    )


async def _build_debits_worker(redis_client: Redis) -> StreamConsumer:
    return DebitWorker(
        settlement_port=WalletsService(wallets_dao=WalletsDAO()),
        redis_client=redis_client,
        stream_name=STREAM_DEBITS,
        consumer_group="worker-debits",
    )


async def main_async() -> int:
    try:
        streams = _selected_streams()
        log.info("[STREAMS] Initializing worker-streams", selected=streams)

        warn_deprecated_env_vars()
        validate_required_env_vars()

        from ee.src.core.licenses.cloud import (  # noqa: PLC0415
            validate_cloud_license,
        )

        validate_cloud_license()
        await check_data_keys(workload="worker-streams")
        bootstrap_entitlements_services()

        bootstrap_access()

        # The socket timeout outlasts XREADGROUP(block=5000ms), see streams_client_options.
        redis_client = Redis.from_url(
            env.redis.uri_durable,
            decode_responses=False,
            **streams_client_options(),
        )

        builders = {
            "spans": _build_spans_worker,
            "records": _build_records_worker,
            "events": _build_events_worker,
            "sessions": _build_sessions_worker,
        }
        if WALLET_STREAMS_ENABLED:
            builders["measurements"] = _build_measurements_worker
            builders["debits"] = _build_debits_worker

        consumers: List[StreamConsumer] = [
            await builders[name](redis_client) for name in streams
        ]
        # The `sessions` loop also runs the producer of child updates, beside the
        # channels outbox, on its own stream: an explicit selector that names
        # `sessions` gets both, so no deployment needs a new selector name.
        if "sessions" in streams:
            consumers.append(await _build_child_updates_worker(redis_client))

        for consumer in consumers:
            await _initialize_consumer(consumer)

        if env.sessions.shared_reader and "records" in streams:
            try:
                live_relay = await _build_live_relay_worker(redis_client)
                await _initialize_consumer(live_relay)
            except Exception:
                log.error(
                    "[STREAMS] Live relay disabled after initialization failure",
                    exc_info=True,
                )
            else:
                consumers.append(live_relay)

        # SIGTERM is what Docker/Kubernetes/watchmedo send to stop us; without a
        # handler asyncio.run never unwinds and the consumers are hard-killed
        # mid-loop. Mirrors worker_queues so the two entrypoints shut down the
        # same way.
        shutdown_event = asyncio.Event()
        loop = asyncio.get_running_loop()
        for sig in (signal.SIGINT, signal.SIGTERM):
            loop.add_signal_handler(sig, shutdown_event.set)

        log.info("[STREAMS] Starting worker-streams", selected=streams)

        return await run_consumers_until_shutdown(consumers, shutdown_event)

    except Exception:
        log.error("[STREAMS] Fatal error", exc_info=True)
        return 1


def main() -> int:
    # Ahead of asyncio.run, because the first engine is built inside main_async
    # and keeps whichever profile is current when it is built.
    set_pool_profile(PROFILE_WORKER)

    try:
        return asyncio.run(main_async())
    except KeyboardInterrupt:
        log.info("[STREAMS] Shutdown requested")
        return 0
    except Exception:
        log.error("[STREAMS] Fatal error", exc_info=True)
        return 1


if __name__ == "__main__":
    sys.exit(main())
