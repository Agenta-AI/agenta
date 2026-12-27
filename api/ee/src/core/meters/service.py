from typing import Awaitable, Tuple, Callable, List, Optional
from uuid import uuid4

from oss.src.utils.logging import get_module_logger
from oss.src.utils.lazy import _load_stripe

from ee.src.core.access.entitlements.types import Quota
from ee.src.core.access.entitlements.types import Counter, Gauge, REPORTS
from ee.src.core.subscriptions.settings import get_stripe_meter_price
from ee.src.core.meters.types import MeterDTO, MeterScope, MeterPeriod, Meters
from ee.src.core.meters.interfaces import MetersDAOInterface

log = get_module_logger(__name__)

# Value-based identity sets for routing `meter.key` (a `Meters` enum) to its
# entitlement-side family. Using `meter.key.value in {...}` instead of
# `meter.key.name in Gauge.__members__` keeps these checks correct if the
# entitlement enums are ever renamed without touching the meter-side `Meters`
# enum or vice-versa — names can drift, slug values cannot.
_GAUGE_SLUGS: frozenset[str] = frozenset(g.value for g in Gauge)
_COUNTER_SLUGS: frozenset[str] = frozenset(c.value for c in Counter)


class MetersService:
    def __init__(
        self,
        meters_dao: MetersDAOInterface,
    ):
        self.meters_dao = meters_dao

    async def dump(
        self,
        limit: Optional[int] = None,
    ) -> List[MeterDTO]:
        return await self.meters_dao.dump(limit=limit)

    async def bump(
        self,
        *,
        meters: List[MeterDTO],
        synced_read: Optional[dict] = None,
    ) -> None:
        await self.meters_dao.bump(meters=meters, synced_read=synced_read)

    async def fetch(
        self,
        *,
        scope: MeterScope,
        key: Optional[Meters] = None,
        period: Optional[MeterPeriod] = None,
    ) -> List[MeterDTO]:
        return await self.meters_dao.fetch(
            scope=scope,
            key=key,
            period=period,
        )

    async def check(
        self,
        *,
        meter: MeterDTO,
        quota: Quota,
        anchor: Optional[int] = None,
    ) -> Tuple[bool, MeterDTO]:
        return await self.meters_dao.check(meter=meter, quota=quota, anchor=anchor)

    async def adjust(
        self,
        *,
        meter: MeterDTO,
        quota: Quota,
        anchor: Optional[int] = None,
    ) -> Tuple[bool, MeterDTO, Callable]:
        return await self.meters_dao.adjust(meter=meter, quota=quota, anchor=anchor)

    async def report(
        self,
        renew: Optional[Callable[[], Awaitable[bool]]] = None,
    ):
        stripe = _load_stripe()
        if stripe is None:
            log.warn("✗ Stripe unavailable")
            return

        log.info("[report] ============================================")
        log.info("[report] Starting meter report job")
        log.info("[report] ============================================")
        job_id = uuid4().hex[:12]
        log.info(f"[report] Job id: {job_id}")

        BATCH_SIZE = 100
        MAX_BATCHES = 50  # Safety limit: 50 batches * 100 meters = 5000 meters max
        total_reported = 0
        total_skipped = 0
        total_errors = 0
        batch_number = 0

        while True:
            batch_number += 1

            if batch_number > MAX_BATCHES:
                log.error(
                    f"[report] ⚠️  Reached maximum batch limit ({MAX_BATCHES}), stopping to prevent infinite loop"
                )
                break

            log.info(f"[report] Processing batch #{batch_number}")

            try:
                meters = await self.dump(limit=BATCH_SIZE)
                log.info(
                    f"[report] Dumped {len(meters)} meters for batch #{batch_number}"
                )

                if not meters:
                    log.info("[report] No more meters to process")
                    break

            except Exception:  # pylint: disable=broad-exception-caught
                log.error(
                    f"[report] Error dumping meters for batch #{batch_number}:",
                    exc_info=True,
                )
                break

            reported_count = 0
            skipped_count = 0
            error_count = 0
            # Meters to bump = flush from dump(). Includes both successfully
            # reported meters AND non-reportable meters (no subscription,
            # missing customer_id, etc.). Only actual Stripe API failures
            # are excluded so they get retried on the next run.
            meters_to_bump: List[MeterDTO] = []
            # Meter id -> the value its Stripe event reported up to.
            reported_up_to: dict = {}

            for idx, meter in enumerate(meters, 1):
                if meter.subscription is None:
                    # No subscription — not reportable to Stripe, but still
                    # bump so dump() doesn't return it forever.
                    skipped_count += 1
                    meters_to_bump.append(meter)
                    continue

                try:
                    if meter.key.value not in REPORTS:
                        # Key not in REPORTS — not reportable to Stripe.
                        # Bump to flush from dump().
                        skipped_count += 1
                        meters_to_bump.append(meter)
                        continue

                    subscription_id = meter.subscription.subscription_id
                    customer_id = meter.subscription.customer_id

                    if not subscription_id:
                        # Missing subscription_id — can't report to Stripe.
                        # Bump to flush from dump().
                        skipped_count += 1
                        meters_to_bump.append(meter)
                        continue

                    if not customer_id:
                        # Missing customer_id — can't report to Stripe.
                        # Bump to flush from dump().
                        log.warn(
                            f"[report] Skipping meter {meter.organization_id}/{meter.key} - missing customer_id"
                        )
                        skipped_count += 1
                        meters_to_bump.append(meter)
                        continue

                    if meter.key.value in _GAUGE_SLUGS:
                        try:
                            meter_name = REPORTS.get(meter.key.value)
                            if not meter_name:
                                log.warn(
                                    f"[report] Skipping meter {meter.organization_id}/{meter.key} - no Stripe meter mapping"
                                )
                                skipped_count += 1
                                meters_to_bump.append(meter)
                                continue

                            price_id = get_stripe_meter_price(
                                meter.subscription.plan,
                                meter_name,
                            )

                            if not price_id:
                                log.warn(
                                    f"[report] Skipping meter {meter.organization_id}/{meter.key} - missing price_id"
                                )
                                skipped_count += 1
                                meters_to_bump.append(meter)
                                continue

                            _id = None
                            for item in stripe.SubscriptionItem.list(
                                subscription=subscription_id,
                            ).auto_paging_iter():
                                if item.price.id == price_id:
                                    _id = item.id
                                    break

                            if not _id:
                                log.warn(
                                    f"[report] Skipping meter {meter.organization_id}/{meter.key} - subscription item not found"
                                )
                                skipped_count += 1
                                meters_to_bump.append(meter)
                                continue

                            quantity = meter.value
                            items = [{"id": _id, "quantity": quantity}]

                            log.info(
                                f"[stripe] gauge-update attempt: job={job_id} "
                                f"org={meter.organization_id} key={meter.key} "
                                f"period={meter.year}-{meter.month} synced={meter.synced} value={meter.value} "
                                f"subscription={subscription_id} customer={customer_id} item={_id} quantity={quantity}"
                            )
                            stripe.Subscription.modify(
                                subscription_id,
                                items=items,
                            )

                            reported_count += 1
                            meters_to_bump.append(meter)
                            log.info(
                                f"[stripe] gauge-update success: job={job_id} "
                                f"org={meter.organization_id} key={meter.key} "
                                f"period={meter.year}-{meter.month} synced={meter.synced} value={meter.value} "
                                f"subscription={subscription_id} customer={customer_id} item={_id} quantity={quantity}"
                            )
                            log.info(
                                f"[stripe] updating:  {meter.organization_id} |         | {'sync ' if meter.key.value in REPORTS else '     '} | {meter.key}: {meter.value}"
                            )

                        except Exception:  # pylint: disable=broad-exception-caught
                            # Actual Stripe API failure — do NOT bump so it
                            # gets retried on the next run.
                            log.error(
                                f"[report] Error modifying subscription for "
                                f"job={job_id} org={meter.organization_id} key={meter.key} "
                                f"period={meter.year}-{meter.month} synced={meter.synced} value={meter.value} "
                                f"subscription={subscription_id} customer={customer_id}",
                                exc_info=True,
                            )
                            error_count += 1
                            continue

                    if meter.key.value in _COUNTER_SLUGS:
                        try:
                            event_name = REPORTS.get(meter.key.value)
                            if not event_name:
                                log.warn(
                                    f"[report] Skipping meter {meter.organization_id}/{meter.key} - no Stripe meter mapping"
                                )
                                skipped_count += 1
                                meters_to_bump.append(meter)
                                continue
                            # An earlier run may have sent this amount without recording
                            # it. Stripe refuses a repeated identifier whatever its
                            # delta, so the repeat must carry the same amount.
                            pending = (
                                meter.reporting is not None
                                and meter.reporting > meter.synced
                            )
                            target = meter.reporting if pending else meter.value
                            delta = max(target - meter.synced, 0)

                            if delta == 0:
                                # Nothing to report — bump to flush from dump().
                                skipped_count += 1
                                meters_to_bump.append(meter)
                                continue

                            if not pending and not await self.meters_dao.claim(
                                meter=meter
                            ):
                                log.warn(
                                    f"[report] Skipping meter {meter.organization_id}/{meter.key} - row changed since the dump"
                                )
                                skipped_count += 1
                                continue

                            payload = {"delta": delta, "customer_id": customer_id}
                            event_identifier = (
                                f"{meter.organization_id}:"
                                f"{meter.key.value}:"
                                f"{meter.year}:{meter.month}:"
                                f"{meter.synced}"
                            )

                            log.info(
                                f"[stripe] counter-event attempt: job={job_id} "
                                f"org={meter.organization_id} key={meter.key} "
                                f"period={meter.year}-{meter.month} synced={meter.synced} value={meter.value} delta={delta} "
                                f"event={event_name} customer={customer_id} identifier={event_identifier}"
                            )
                            stripe.billing.MeterEvent.create(
                                event_name=event_name,
                                payload=payload,
                                identifier=event_identifier,
                            )

                            reported_count += 1
                            reported_up_to[meter.meter_id] = target
                            meters_to_bump.append(meter)
                            log.info(
                                f"[stripe] counter-event success: job={job_id} "
                                f"org={meter.organization_id} key={meter.key} "
                                f"period={meter.year}-{meter.month} synced={meter.synced} value={meter.value} delta={delta} "
                                f"event={event_name} customer={customer_id} identifier={event_identifier}"
                            )
                            log.info(
                                f"[stripe] reporting: {meter.organization_id} | {(('0' if (meter.month != 0 and meter.month < 10) else '') + str(meter.month)) if meter.month != 0 else '  '}.{meter.year if meter.year else '    '} | {'sync ' if meter.key.value in REPORTS else '     '} | {meter.key}: {delta}"
                            )

                        except stripe.error.InvalidRequestError as e:
                            # Stripe deduplicates MeterEvents by identifier.
                            # If the event already exists, treat this as idempotent
                            # success and bump synced to avoid infinite retries.
                            if "event already exists with identifier" in str(e).lower():
                                log.warn(
                                    f"[stripe] counter-event duplicate (idempotent): job={job_id} "
                                    f"org={meter.organization_id} key={meter.key} "
                                    f"period={meter.year}-{meter.month} synced={meter.synced} value={meter.value} delta={delta} "
                                    f"event={event_name} customer={customer_id} identifier={event_identifier}"
                                )
                                reported_count += 1
                                reported_up_to[meter.meter_id] = target
                                meters_to_bump.append(meter)
                                continue
                            raise

                        except Exception:  # pylint: disable=broad-exception-caught
                            # Actual Stripe API failure — do NOT bump so it
                            # gets retried on the next run.
                            log.error(
                                f"[report] Error creating meter event for "
                                f"job={job_id} org={meter.organization_id} key={meter.key} "
                                f"period={meter.year}-{meter.month} synced={meter.synced} value={meter.value} delta={delta} "
                                f"event={event_name} customer={customer_id} identifier={event_identifier}",
                                exc_info=True,
                            )
                            error_count += 1
                            continue

                except Exception:  # pylint: disable=broad-exception-caught
                    log.error(
                        f"[report] Error reporting meter {meter.organization_id}/{meter.key}:",
                        exc_info=True,
                    )
                    error_count += 1

            log.info(
                f"[report] Batch #{batch_number}: {reported_count} reported, {skipped_count} skipped, {error_count} errors"
            )

            # Set synced = the amount sent, or value for meters with nothing to send, for
            # all meters we want to flush from dump().
            # This includes both successfully reported AND non-reportable meters.
            # Only actual Stripe API failures are excluded (not in meters_to_bump).
            # Keep the dumped `synced` of each row: the bump is a compare-and-set on it,
            # so a row moved, recreated or folded since the dump is not overwritten.
            synced_read = {meter.meter_id: meter.synced for meter in meters_to_bump}
            for meter in meters_to_bump:
                meter.synced = reported_up_to.get(meter.meter_id, meter.value)

            if not meters_to_bump:
                log.info(f"[report] Batch #{batch_number}: no meters to bump")
                total_skipped += skipped_count
                total_errors += error_count
                continue

            try:
                log.info(
                    f"[report] Bumping batch #{batch_number} ({len(meters_to_bump)} meters)"
                )
                await self.bump(meters=meters_to_bump, synced_read=synced_read)
                log.info(f"[report] ✅ Batch #{batch_number} completed successfully")
            except Exception:  # pylint: disable=broad-exception-caught
                log.error(
                    f"[report] ❌ Error bumping batch #{batch_number}:", exc_info=True
                )
                total_errors += len(meters)
                # Avoid re-reporting the same unsynced batch in this same run.
                break

            # Renew lock after each batch to prevent expiration during long runs
            if renew:
                try:
                    renewed = await renew()
                    if not renewed:
                        log.error(
                            "[report] Lock renewal rejected (expired or lost ownership), stopping job"
                        )
                        break
                except Exception:
                    log.error("[report] Failed to renew lock", exc_info=True)
                    break

            # Update totals
            total_reported += reported_count
            total_skipped += skipped_count
            total_errors += error_count

        log.info("[report] ============================================")
        log.info("[report] ✅ REPORT JOB COMPLETED")
        log.info(f"[report] Total batches: {batch_number}")
        log.info(f"[report] Total reported: {total_reported}")
        log.info(f"[report] Total skipped: {total_skipped}")
        log.info(f"[report] Total errors: {total_errors}")
        log.info("[report] ============================================")
