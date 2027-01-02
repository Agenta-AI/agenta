from functools import cache
from typing import Optional
from uuid import UUID

from fastapi import Depends, FastAPI
from fastapi.openapi.utils import get_openapi

from oss.src.utils.env import env
from oss.src.core.cost_limits.service import cost_limits_enabled
from oss.src.utils.logging import get_module_logger
from oss.src.middlewares.auth import require_admin
from oss.src.middlewares.private_port import PrivateApp

from oss.src.dbs.postgres.shared.engine import (
    get_transactions_engine,
    get_analytics_engine,
)
from oss.src.dbs.redis.shared.engine import get_lock_engine, get_streams_engine
from oss.src.dbs.postgres.events.dao import EventsDAO
from oss.src.dbs.postgres.sessions.records.dao import RecordsDAO
from oss.src.core.events.service import EventsService
from oss.src.core.sessions.records.service import RecordsService

from ee.src.dbs.postgres.meters.dao import MetersDAO
from ee.src.dbs.postgres.subscriptions.dao import SubscriptionsDAO
from ee.src.dbs.postgres.organizations.dao import OrganizationDomainsDAO
from ee.src.dbs.postgres.events.dao import EventsRetentionDAO
from ee.src.dbs.postgres.sessions.records.dao import RecordsRetentionDAO

from ee.src.core.meters.service import MetersService
from ee.src.core.subscriptions.service import SubscriptionsService
from ee.src.core.events.service import EventsRetentionService
from ee.src.core.sessions.records.service import RecordsRetentionService
from ee.src.core.organizations.service import register_wallets_service
from ee.src.core.fraud.service import FraudService, register_fraud_service
from ee.src.dbs.postgres.fraud.dao import FraudDAO
from ee.src.core.accounts.service import (
    AccountTombstonesService,
    register_account_tombstones_service,
)
from ee.src.dbs.postgres.accounts.dao import AccountTombstonesDAO

from ee.src.apis.fastapi.access.router import AccessRouter
from ee.src.apis.fastapi.events.router import EventsRouter, EventsRetentionRouter
from ee.src.apis.fastapi.sessions.records.router import RecordsRetentionRouter
from ee.src.apis.fastapi.organizations.router import router as organization_router
from ee.src.core.access.entitlements.service import (
    bootstrap_entitlements_services,
    plan_for,
)

from ee.src.apis.fastapi.spans.router import SpansRetentionRouter

from ee.src.core.tracing.service import TracingRetentionService

from ee.src.dbs.postgres.tracing.dao import TracingRetentionDAO

_full_profile = env.agenta.api.profile == "full"

if _full_profile:
    from ee.src.apis.fastapi.billing.router import BillingRouter
    from ee.src.apis.fastapi.wallets.router import WalletsRouter
    from ee.src.core.measurements.sandboxes import SandboxUsageService
    from ee.src.core.wallets.usage.service import WalletUsageService
    from ee.src.dbs.postgres.measurements.usage import MeasurementUsageDAO
    from ee.src.dbs.postgres.wallets.usage import WalletUsageDAO
    from ee.src.dbs.redis.wallets.streams import RedisMeasurementPublisher
    from ee.src.dbs.redis.wallets.turns import RedisSessionTurnHolds, RedisTurnSlots

# DBS --------------------------------------------------------------------------

# Get engines from shared initialization (instantiated in routers.py)
_transactions_engine = get_transactions_engine()
_analytics_engine = get_analytics_engine()

meters_dao = MetersDAO(engine=_transactions_engine)

subscriptions_dao = SubscriptionsDAO(engine=_transactions_engine)

organization_domains_dao = OrganizationDomainsDAO(engine=_transactions_engine)

events_dao = EventsDAO(engine=_analytics_engine)
events_retention_dao = EventsRetentionDAO(
    transactions_engine=_transactions_engine,
    analytics_engine=_analytics_engine,
)

records_dao = RecordsDAO(engine=_analytics_engine)
records_retention_dao = RecordsRetentionDAO(
    transactions_engine=_transactions_engine,
    analytics_engine=_analytics_engine,
)

tracing_retention_dao = TracingRetentionDAO(
    transactions_engine=_transactions_engine,
    analytics_engine=_analytics_engine,
)

# CORE -------------------------------------------------------------------------

meters_service = MetersService(
    meters_dao=meters_dao,
)

events_service = EventsService(
    events_dao=events_dao,
)

events_retention_service = EventsRetentionService(
    events_retention_dao=events_retention_dao,
)

records_service = RecordsService(
    records_dao=records_dao,
)

records_retention_service = RecordsRetentionService(
    records_retention_dao=records_retention_dao,
)


async def _read_plan(organization_id: UUID) -> Optional[str]:
    subscription = await subscriptions_dao.read(organization_id=str(organization_id))
    return subscription.plan if subscription else None


fraud_dao = FraudDAO(engine=_transactions_engine)


async def _grants_blocked(organization_id: UUID) -> bool:
    # `fraud_service` is built below, once `wallets_service` exists. The marker blocks
    # the daily grant only while the organization is free and has never paid.
    return await fraud_service.grants_blocked(organization_id=organization_id)


@cache
def _get_wallets_service():
    # A previous deployment may have granted credits before the profile changed.
    from ee.src.core.wallets.service import WalletsService
    from ee.src.dbs.postgres.wallets.dao import WalletsDAO

    return WalletsService(
        wallets_dao=WalletsDAO(engine=_transactions_engine),
        plan_reader=_read_plan,
        grants_blocked_reader=_grants_blocked,
    )


wallets_service = _get_wallets_service() if _full_profile else None
if _full_profile:
    wallet_usage_service = WalletUsageService(
        wallets_dao=wallets_service.wallets_dao,
        usage_dao=WalletUsageDAO(engine=_transactions_engine),
        measurements_dao=MeasurementUsageDAO(engine=_analytics_engine),
    )

    # The signup and organization-creation hooks provision wallets through this instance.
    register_wallets_service(wallets_service=wallets_service)


tracing_retention_service = TracingRetentionService(
    tracing_retention_dao=tracing_retention_dao,
)

subscription_service = SubscriptionsService(
    subscriptions_dao=subscriptions_dao,
    wallets_service=wallets_service,
)


fraud_service = FraudService(
    fraud_dao=fraud_dao, get_wallets_service=_get_wallets_service
)
register_fraud_service(fraud_service=fraud_service)
# Written by the self-service deletion and read at signup, both through seams.
register_account_tombstones_service(
    account_tombstones_service=AccountTombstonesService(
        tombstones_dao=AccountTombstonesDAO(engine=_transactions_engine),
        fraud_dao=fraud_dao,
    )
)

# Wire entitlements module against the freshly-built services so the
# `BillingRouter` and the entitlements helper share one instance each.
bootstrap_entitlements_services(
    meters_service=meters_service,
    subscriptions_service=subscription_service,
)

# APIS -------------------------------------------------------------------------

access_router = AccessRouter()

if _full_profile:
    billing_router = BillingRouter(
        subscription_service=subscription_service,
        meters_service=meters_service,
        wallets_service=wallets_service,
    )

    wallets_router = WalletsRouter(
        wallet_usage_service=wallet_usage_service,
        sandbox_usage_service=SandboxUsageService(
            wallet=wallets_service,
            publisher=RedisMeasurementPublisher(
                redis_client=get_streams_engine().get_redis()
            ),
            turn_slots=RedisTurnSlots(redis_client=get_lock_engine()),
            session_holds=RedisSessionTurnHolds(redis_client=get_lock_engine()),
            plan_for=plan_for,
        ),
    )


spans_retention_router = SpansRetentionRouter(
    tracing_retention_service=tracing_retention_service,
)

events_router = EventsRouter(
    events_service=events_service,
)

events_retention_router = EventsRetentionRouter(
    events_retention_service=events_retention_service,
)

records_retention_router = RecordsRetentionRouter(
    records_retention_service=records_retention_service,
)

log = get_module_logger(__name__)


def extend_main(app: FastAPI):
    # ROUTES -------------------------------------------------------------------

    app.include_router(
        router=access_router.router,
        prefix="/access",
        tags=["Access"],
    )

    if _full_profile:
        app.include_router(
            router=billing_router.router,
            prefix="/billing",
            tags=["Billing"],
        )

        app.include_router(
            router=billing_router.admin_router,
            prefix="/admin/billing",
            dependencies=[Depends(require_admin)],
            tags=["Admin"],
            include_in_schema=False,
        )

        # Served while either the wallet or the cost limits are on. With both off there is no
        # limit to apply: the runner gets a 404 and runs the turn.
        if env.wallets.enabled or cost_limits_enabled():
            app.include_router(
                router=wallets_router.admission_router,
                prefix="/wallets",
                tags=["Wallets"],
            )

        app.include_router(
            router=billing_router.maintenance_router,
            prefix="/admin/billing",
            dependencies=[Depends(require_admin)],
            tags=["Admin"],
            include_in_schema=False,
        )

        # Absent, not refused, while the wallet is off: every route here is then a 404.
        if env.wallets.enabled:
            app.include_router(
                router=wallets_router.router,
                prefix="/wallets",
                tags=["Wallets"],
            )

    app.include_router(
        router=spans_retention_router.maintenance_router,
        prefix="/admin/spans",
        dependencies=[Depends(require_admin)],
        tags=["Admin"],
        include_in_schema=False,
    )

    app.include_router(
        router=events_retention_router.maintenance_router,
        prefix="/admin/events",
        dependencies=[Depends(require_admin)],
        tags=["Admin"],
        include_in_schema=False,
    )

    app.include_router(
        router=records_retention_router.maintenance_router,
        prefix="/admin/records",
        dependencies=[Depends(require_admin)],
        tags=["Admin"],
        include_in_schema=False,
    )

    app.include_router(
        router=events_router.router,
        prefix="/events",
        tags=["Events"],
    )

    # ROUTES (more) ------------------------------------------------------------

    app.include_router(
        organization_router,
        prefix="/organizations",
        tags=["Organizations"],
    )

    # --------------------------------------------------------------------------

    return app


def mount_private_routes(private_app: PrivateApp) -> None:
    """Mount the billing and retention routes of the private port, each in its class."""
    if _full_profile:
        private_app.mount_admin_routes(billing_router, "/admin/billing")
        private_app.mount_maintenance_routes(billing_router, "/admin/billing")

    private_app.mount_maintenance_routes(spans_retention_router, "/admin/spans")
    private_app.mount_maintenance_routes(events_retention_router, "/admin/events")
    private_app.mount_maintenance_routes(records_retention_router, "/admin/records")


def extend_app_schema(app: FastAPI):
    def custom_openapi():
        """
        EE-aware OpenAPI schema generator, replaces FastAPI's default.

        Extends the OSS schema with:
        - APIKeyHeader security scheme and global security requirement
        - Server URL pinned from config

        Result is cached on app.openapi_schema and built only once per lifetime.
        """
        if app.openapi_schema:
            return app.openapi_schema

        oss_tags = list(app.openapi_tags or [])
        # Insert Access then Billing right before the Legacy tag so the final
        # order is: ...domain tags..., Access, Billing, Legacy, Deprecated.
        legacy_idx = next(
            (i for i, t in enumerate(oss_tags) if t.get("name") == "Legacy"),
            len(oss_tags),
        )
        oss_tags.insert(
            legacy_idx,
            {
                "name": "Access",
                "description": "Authentication discovery, organization access checks, and SSO callback endpoints.",
            },
        )
        if _full_profile:
            oss_tags.insert(
                legacy_idx + 1,
                {
                    "name": "Billing",
                    "description": "Subscription, plan, and usage endpoints for workspace billing.",
                },
            )

        schema = get_openapi(
            title="Agenta API",
            version=app.version,
            description="Agenta API",
            contact={
                "name": "Agenta",
                "url": "https://agenta.ai",
                "email": "team@agenta.ai",
            },
            routes=app.routes,
            tags=oss_tags,
        )
        schema.setdefault("components", {})
        schema["components"]["securitySchemes"] = {
            "APIKeyHeader": {
                "type": "apiKey",
                "name": "Authorization",
                "in": "header",
            }
        }
        schema["security"] = [{"APIKeyHeader": []}]
        schema["servers"] = [{"url": env.agenta.api_url}]

        app.openapi_schema = schema
        return app.openapi_schema

    app.openapi = custom_openapi  # type: ignore
    return app
