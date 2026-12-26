"""The rate card and the charge it produces.

Amounts are pinned to integers worked out by hand from the vendor rates in
`ee/src/core/measurements/rate_card.py` times 1.05, never asserted as `> 0`, so a changed
rate is a reviewable edit here and an accidental one is a failure. The synthetic mock rows
bill $1.05 input, $0.105 cache read, $1.3125 cache write and $4.20 output per million.
"""

from datetime import date, datetime, timedelta, timezone
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path

import fakeredis.aioredis as fakeredis
import pytest

from oss.src.core.gateways.llms.catalog import (
    BUILTIN_LLM_PROVIDERS,
    builtin_llm_endpoint,
)
from oss.src.utils.env import env

from ee.src.core.measurements import rate_card
from ee.src.core.measurements.charges import calculate_charge
from ee.src.core.measurements.rate_card import (
    RATE_CARD_VERSION,
    VENDOR_TOKEN_RATES,
    VENDOR_MARKUP,
    RequestRates,
    TokenRates,
    billed_rates,
    token_rates_for,
)
from ee.src.core.wallets.contracts import MeasurementComponentV1
from ee.src.core.wallets.errors import UnpricedMeasurementError
from ee.src.core.wallets.streaming import serialize_measurement_command
from ee.src.tasks.asyncio.measurements import worker as worker_module
from ee.src.tasks.asyncio.measurements.worker import MeasurementWorker
from ee.tests.pytest.utils.measurements.fakes import (
    InMemoryDebitPublisher,
    InMemoryMeasurementPublisher,
    InMemoryMeasurementsDAO,
)
from ee.tests.pytest.utils.measurements.mcp_producer import publish_mcp_measurement
from ee.tests.pytest.utils.wallets.builders import build_measurement_command
from uuid import uuid4


def _llm(**values: int):
    return build_measurement_command(
        components=[
            MeasurementComponentV1(key=key, value=value)
            for key, value in values.items()
        ]
    )


def test_every_token_kind_is_priced_at_its_own_rate_and_request_count_is_free():
    command = _llm(
        request_count=1,
        input_tokens=200,
        cache_read_tokens=1000,
        cache_write_tokens=50,
        output_tokens=380,
    )

    # 200 x 1_050_000 + 1000 x 105_000 + 50 x 1_312_500 + 380 x 4_200_000
    # = 210_000_000 + 105_000_000 + 65_625_000 + 1_596_000_000 = 1_976_625_000
    # micro-musd; / 1_000_000, rounded up = 1977 musd.
    assert calculate_charge(command=command) == (1977, RATE_CARD_VERSION)


@pytest.mark.parametrize(
    "values, amount",
    [
        ({"cache_read_tokens": 200}, 21),  # exactly 21_000_000: 21 micro-dollars
        ({"cache_read_tokens": 201}, 22),  # 21_105_000: rounds up, never down
        ({"cache_read_tokens": 1}, 1),  # a positive charge never rounds to nothing
        ({"input_tokens": 3}, 4),  # 3_150_000
    ],
)
def test_the_total_is_rounded_up_once(values, amount):
    assert calculate_charge(command=_llm(**values)) == (amount, RATE_CARD_VERSION)


def test_a_call_that_used_no_priced_quantity_is_not_charged():
    assert calculate_charge(command=_llm(request_count=1, input_tokens=0)) is None


@pytest.mark.parametrize("endpoint_kind", ["standard", "custom"])
def test_a_call_on_the_customers_own_credential_is_never_charged(endpoint_kind):
    command = build_measurement_command(endpoint_kind=endpoint_kind)

    assert calculate_charge(command=command) is None


def test_an_unpriced_builtin_model_is_not_a_free_one():
    command = build_measurement_command(
        resource_key="llm:mock:not-on-the-card",
        resource_locator={"provider": "mock", "model": "not-on-the-card"},
    )

    with pytest.raises(UnpricedMeasurementError):
        calculate_charge(command=command)


def test_a_builtin_measurement_of_a_kind_the_card_does_not_price_is_unpriced():
    with pytest.raises(UnpricedMeasurementError):
        calculate_charge(command=build_measurement_command(gateway_kind="sbx"))


@pytest.mark.asyncio
@pytest.mark.parametrize("request_count, amount", [(1, 50), (3, 150)])
async def test_mcp_keeps_the_flat_per_request_charge_it_had(request_count, amount):
    command = await publish_mcp_measurement(
        project_id=uuid4(),
        publisher=InMemoryMeasurementPublisher(),
        request_count=request_count,
    )

    assert calculate_charge(command=command) == (amount, RATE_CARD_VERSION)


@pytest.mark.asyncio
async def test_an_unpriced_mcp_server_is_not_a_free_one():
    command = await publish_mcp_measurement(
        project_id=uuid4(), publisher=InMemoryMeasurementPublisher(), server="unknown"
    )

    with pytest.raises(UnpricedMeasurementError):
        calculate_charge(command=command)


def test_the_version_changes_whenever_any_rate_does(monkeypatch):
    assert rate_card._version() == RATE_CARD_VERSION

    monkeypatch.setitem(
        rate_card.REQUEST_RATES, "agenta", RequestRates(musd_per_request=51)
    )

    assert rate_card._version() != RATE_CARD_VERSION


def test_every_model_the_builtin_namespace_serves_has_a_rate(monkeypatch):
    """Open-design item 19. The `builtin` catalogue is code, so a model added to it
    without a rate fails here rather than as a dead-lettered measurement in production."""
    monkeypatch.setattr(env.mock_gateways, "enabled", True)
    monkeypatch.setattr(env.llm_gateway, "vertex_sa_json_b64", "e30=")
    monkeypatch.setattr(env.llm_gateway, "vertex_project", "agenta-test")
    served = [
        (provider, model)
        for provider in BUILTIN_LLM_PROVIDERS
        for model in builtin_llm_endpoint(provider_key=provider).data.models.enumerate()
    ]

    assert served
    assert [
        (provider, model)
        for provider, model in served
        if token_rates_for(
            provider=provider, model=model, at=datetime.now(timezone.utc)
        )
        is None
    ] == []


_LAST_SECOND_OF_2026 = datetime(2026, 12, 31, 23, 59, 59, tzinfo=timezone.utc)
_FIRST_SECOND_OF_2027 = datetime(2027, 1, 1, 0, 0, 0, tzinfo=timezone.utc)


def _gemini_command(model, *, created_at):
    return build_measurement_command(
        resource_key=f"llm:agenta:{model}",
        resource_locator={"provider": "agenta", "model": model},
        components=[
            MeasurementComponentV1(key="input_tokens", value=2457),
            MeasurementComponentV1(key="cache_read_tokens", value=12256),
            MeasurementComponentV1(key="output_tokens", value=68),
        ],
        created_at=created_at,
    )


def _gemini_charge(model, *, created_at=_LAST_SECOND_OF_2026):
    return calculate_charge(command=_gemini_command(model, created_at=created_at))


_FLASH_MODELS = ["google/gemini-3.7-flash", "google/gemini-3.8-flash"]


@pytest.mark.parametrize("model", _FLASH_MODELS)
@pytest.mark.parametrize(
    "created_at",
    [
        datetime(2026, 10, 2, 0, 0, 0, tzinfo=timezone.utc),
        _LAST_SECOND_OF_2026,
    ],
)
def test_gemini_flash_through_2026_is_priced_at_the_list_price_times_one_point_zero_five(
    model, created_at
):
    """List price "through December 31, 2026" (global): $0.75 input, $0.075 cached
    input, $3.75 output per million tokens. Ours is x 1.05: 787_500 / 78_750 / 3_937_500."""
    # 2457 x 787_500 + 12256 x 78_750 + 68 x 3_937_500
    # = 1_934_887_500 + 965_160_000 + 267_750_000 = 3_167_797_500; / 1e6 up = 3168
    assert _gemini_charge(model, created_at=created_at) == (3168, RATE_CARD_VERSION)


@pytest.mark.parametrize("model", _FLASH_MODELS)
@pytest.mark.parametrize(
    "created_at",
    [
        _FIRST_SECOND_OF_2027,
        datetime(2027, 1, 1, 0, 0, 5, tzinfo=timezone.utc),
        datetime(2027, 6, 1, 12, 0, 0, tzinfo=timezone.utc),
    ],
)
def test_gemini_flash_from_2027_is_priced_at_the_new_list_price_times_one_point_zero_five(
    model, created_at
):
    """List price "starting January 1, 2027" (global): $1.50 input, $0.15 cached input,
    $7.50 output per million tokens. Ours is x 1.05: 1_575_000 / 157_500 / 7_875_000."""
    # 2457 x 1_575_000 + 12256 x 157_500 + 68 x 7_875_000
    # = 3_869_775_000 + 1_930_320_000 + 535_500_000 = 6_335_595_000; / 1e6 up = 6336
    assert _gemini_charge(model, created_at=created_at) == (6336, RATE_CARD_VERSION)


def test_a_row_starts_at_midnight_utc_of_its_day_in_any_time_zone():
    """2027-01-01 00:30 at UTC+1 is 2026-12-31 23:30 UTC: still the 2026 row."""
    created_at = datetime(2027, 1, 1, 0, 30, 0, tzinfo=timezone(timedelta(hours=1)))

    assert _gemini_charge("google/gemini-3.8-flash", created_at=created_at) == (
        3168,
        RATE_CARD_VERSION,
    )


@pytest.mark.parametrize(
    "model, created_at, amount",
    [
        # Argon's first row starts 2026-12-01: 14322, worked out in the Argon test below.
        (
            "google/gemini-4-argon",
            datetime(2026, 11, 30, 23, 59, 59, tzinfo=timezone.utc),
            14322,
        ),
        # Flash's first row starts 2026-10-02: 3168, worked out in the Flash test above.
        (
            "google/gemini-3.8-flash",
            datetime(2026, 9, 1, 12, 0, 0, tzinfo=timezone.utc),
            3168,
        ),
    ],
)
def test_a_measurement_before_the_models_first_row_is_charged_at_that_row(
    model, created_at, amount
):
    assert _gemini_charge(model, created_at=created_at) == (amount, RATE_CARD_VERSION)


def test_an_unknown_model_is_unpriced_at_any_time():
    with pytest.raises(UnpricedMeasurementError):
        _gemini_charge(
            "google/gemini-9-unknown",
            created_at=datetime(2027, 1, 1, 0, 0, 0, tzinfo=timezone.utc),
        )


@pytest.mark.asyncio
async def test_a_late_first_processing_prices_by_when_the_call_happened(monkeypatch):
    """A measurement from 2026-12-31 first processed on 2027-01-02 keeps the 2026 row."""
    processed_at = datetime(2027, 1, 2, 9, 0, 0, tzinfo=timezone.utc)

    class _ProcessingClock(datetime):
        @classmethod
        def now(cls, tz=None):
            return processed_at

    monkeypatch.setattr(worker_module, "datetime", _ProcessingClock)
    command = _gemini_command(
        "google/gemini-3.8-flash",
        created_at=datetime(2026, 12, 31, 18, 0, 0, tzinfo=timezone.utc),
    )
    publisher = InMemoryDebitPublisher()
    worker = MeasurementWorker(
        measurements_dao=InMemoryMeasurementsDAO(),
        debit_publisher=publisher,
        redis_client=fakeredis.FakeRedis(),
    )

    await worker.process_batch(
        [(b"1-0", {b"data": serialize_measurement_command(command)})]
    )

    [debit] = publisher.published
    assert debit.created_at == processed_at
    assert debit.amount_musd == 3168  # the 2026 row, worked out above
    assert debit.pricing_version == RATE_CARD_VERSION


def test_the_version_changes_when_only_a_start_date_does(monkeypatch):
    [first, second] = VENDOR_TOKEN_RATES[("agenta", "google/gemini-3.8-flash")]
    monkeypatch.setitem(
        VENDOR_TOKEN_RATES,
        ("agenta", "google/gemini-3.8-flash"),
        [first, second.model_copy(update={"effective_from": date(2027, 1, 2)})],
    )

    assert rate_card._version() != RATE_CARD_VERSION


def test_billed_rates_are_the_vendor_rates_times_one_point_zero_five_rounded_up():
    # 4_000_000 x 1.05 = 4_200_000 exactly; 1 x 1.05 = 1.05, rounded up to 2.
    assert billed_rates(
        TokenRates(
            input_musd_per_million=4_000_000,
            cache_read_musd_per_million=200_000,
            cache_write_musd_per_million=1,
            output_musd_per_million=0,
        )
    ) == TokenRates(
        input_musd_per_million=4_200_000,
        cache_read_musd_per_million=210_000,
        cache_write_musd_per_million=2,
        output_musd_per_million=0,
    )


def test_every_billed_rate_is_at_or_above_vendor_cost_times_the_markup():
    assert VENDOR_MARKUP == Decimal("1.05")
    below = [
        (provider, model, row.effective_from.isoformat(), field)
        for (provider, model), rows in VENDOR_TOKEN_RATES.items()
        for row in rows
        for field, vendor in row.vendor_rates.model_dump().items()
        # billed >= vendor x 1.05, in integers: billed x 100 >= vendor x 105
        if getattr(billed_rates(row.vendor_rates), field) * 100 < vendor * 105
    ]

    assert below == []


def test_rows_are_sorted_by_start_date():
    for rows in VENDOR_TOKEN_RATES.values():
        days = [row.effective_from for row in rows]
        assert days == sorted(days) and len(set(days)) == len(days)


@pytest.mark.parametrize("model", ["google/gemini-4-argon", "google/gemini-4-carbon"])
def test_gemini_argon_and_carbon_are_priced_at_the_list_price_times_one_point_zero_five(
    model,
):
    """List price from 2026-12-01, after Google's promotion ended (global): $4 input,
    $0.20 cached input, $20 output per million tokens. Ours is x 1.05."""
    # 2457 x 4_200_000 + 12256 x 210_000 + 68 x 21_000_000
    # = 10_319_400_000 + 2_573_760_000 + 1_428_000_000 = 14_321_160_000; / 1e6 up = 14322
    assert _gemini_charge(model) == (14322, RATE_CARD_VERSION)


def test_gemini_hydrogen_is_priced_at_the_list_price_times_one_point_zero_five():
    """List price read 2026-11-19 (global, no promotion): $1.50 input, $0.075 cached
    input, $7.50 output per million tokens. Ours is x 1.05."""
    # 2457 x 1_575_000 + 12256 x 78_750 + 68 x 7_875_000
    # = 3_869_775_000 + 965_160_000 + 535_500_000 = 5_370_435_000; / 1e6 up = 5371
    assert _gemini_charge("google/gemini-4-hydrogen") == (5371, RATE_CARD_VERSION)


def test_gemini_neon_is_priced_at_the_list_price_times_one_point_zero_five():
    """List price read 2026-11-19 (global, no promotion): $3 input, $0.15 cached input,
    $15 output per million tokens. Ours is x 1.05."""
    # 2457 x 3_150_000 + 12256 x 157_500 + 68 x 15_750_000
    # = 7_739_550_000 + 1_930_320_000 + 1_071_000_000 = 10_740_870_000; / 1e6 up = 10741
    assert _gemini_charge("google/gemini-4-neon") == (10741, RATE_CARD_VERSION)


_LAST_SECOND_BEFORE_PAID_CACHE_WRITES = datetime(
    2027, 1, 11, 23, 59, 59, tzinfo=timezone.utc
)
_FIRST_SECOND_OF_PAID_CACHE_WRITES = datetime(2027, 1, 12, 0, 0, 0, tzinfo=timezone.utc)


@pytest.mark.parametrize(
    "model, created_at, amount",
    [
        # Vendor cache write $1.50, then $1.875, x 1.05. The rest is 965_160_000 cache read
        # + 535_500_000 output = 1_500_660_000 on both days.
        # 2457 x 1_575_000 + 1_500_660_000 = 5_370_435_000
        ("google/gemini-4-hydrogen", _LAST_SECOND_BEFORE_PAID_CACHE_WRITES, 5371),
        # 2457 x 1_968_750 + 1_500_660_000 = 6_337_878_750
        ("google/gemini-4-hydrogen", _FIRST_SECOND_OF_PAID_CACHE_WRITES, 6338),
        # Vendor cache write $3, then $3.75, x 1.05. The rest is 1_930_320_000 cache read
        # + 1_071_000_000 output = 3_001_320_000 on both days.
        # 2457 x 3_150_000 + 3_001_320_000 = 10_740_870_000
        ("google/gemini-4-neon", _LAST_SECOND_BEFORE_PAID_CACHE_WRITES, 10741),
        # 2457 x 3_937_500 + 3_001_320_000 = 12_675_757_500
        ("google/gemini-4-neon", _FIRST_SECOND_OF_PAID_CACHE_WRITES, 12676),
        # Vertex lists no cache write price for Argon and Carbon: still priced as input,
        # 14322, worked out in the Argon test above.
        ("google/gemini-4-argon", _FIRST_SECOND_OF_PAID_CACHE_WRITES, 14322),
        ("google/gemini-4-carbon", _FIRST_SECOND_OF_PAID_CACHE_WRITES, 14322),
    ],
)
def test_gemini_cache_writes_cost_more_from_january_12_2027(model, created_at, amount):
    command = build_measurement_command(
        resource_key=f"llm:agenta:{model}",
        resource_locator={"provider": "agenta", "model": model},
        components=[
            MeasurementComponentV1(key="cache_write_tokens", value=2457),
            MeasurementComponentV1(key="cache_read_tokens", value=12256),
            MeasurementComponentV1(key="output_tokens", value=68),
        ],
        created_at=created_at,
    )

    assert calculate_charge(command=command) == (amount, RATE_CARD_VERSION)


_DOCS_PAGE = (
    Path(__file__).resolve().parents[6]
    / "docs/docs/administration/billing/01-plans-and-credits.mdx"
)
_MUSD_PER_CREDIT = 10_000


def _credits(musd: int) -> str:
    rounded = (Decimal(musd) / _MUSD_PER_CREDIT).quantize(
        Decimal(1), rounding=ROUND_HALF_UP
    )
    return f"About {int(rounded):,}"


def _docs_rows_from_the_rate_card():
    rows = []
    for (provider, model), dated_rows in VENDOR_TOKEN_RATES.items():
        if provider != "agenta":
            continue
        name = " ".join(part.capitalize() for part in model.split("/")[-1].split("-"))
        for row in dated_rows:
            day = row.effective_from
            billed = billed_rates(row.vendor_rates)
            rows.append(
                [
                    name,
                    f"{day:%B} {day.day}, {day.year}",
                    _credits(billed.input_musd_per_million),
                    _credits(billed.cache_read_musd_per_million),
                    _credits(billed.cache_write_musd_per_million),
                    _credits(billed.output_musd_per_million),
                ]
            )
    return rows


def _docs_rows_from_the_page():
    text = _DOCS_PAGE.read_text(encoding="utf-8")
    section = text.split("### Agenta's included models", 1)[1].split("\n\n", 2)[1]
    lines = [line for line in section.splitlines() if line.startswith("|")]
    return [[cell.strip() for cell in line.strip("|").split("|")] for line in lines[2:]]


def test_the_docs_credit_table_equals_the_rate_card():
    assert _docs_rows_from_the_page() == _docs_rows_from_the_rate_card()


def test_the_docs_credit_table_by_hand():
    """1 credit = 10,000 micro-dollars. Flash through 2026: 787_500 / 78_750 / 3_937_500
    = 78.75 / 7.875 / 393.75 credits. Flash from 2027: 1_575_000 / 157_500 / 7_875_000
    = 157.5 / 15.75 / 787.5. Hydrogen: 157.5 / 7.875 / 787.5. Argon and Carbon:
    4_200_000 / 210_000 / 21_000_000 = 420 / 21 / 2,100. Neon: 3_150_000 / 157_500 /
    15_750_000 = 315 / 15.75 / 1,575. A cache write costs the input price, except from
    2027-01-12: Hydrogen 1_968_750 = 196.875, Neon 3_937_500 = 393.75. Halves round up."""
    flash_2026 = ["October 2, 2026", "About 79", "About 8", "About 79", "About 394"]
    flash_2027 = ["January 1, 2027", "About 158", "About 16", "About 158", "About 788"]
    hydrogen = ["About 158", "About 8"]  # input, cached input
    argon_carbon = ["About 420", "About 21", "About 420", "About 2,100"]
    neon = ["About 315", "About 16"]
    assert _docs_rows_from_the_rate_card() == [
        ["Gemini 3.7 Flash", *flash_2026],
        ["Gemini 3.7 Flash", *flash_2027],
        ["Gemini 3.8 Flash", *flash_2026],
        ["Gemini 3.8 Flash", *flash_2027],
        ["Gemini 4 Hydrogen", "November 19, 2026", *hydrogen, "About 158", "About 788"],
        ["Gemini 4 Hydrogen", "January 12, 2027", *hydrogen, "About 197", "About 788"],
        ["Gemini 4 Argon", "December 1, 2026", *argon_carbon],
        ["Gemini 4 Carbon", "December 1, 2026", *argon_carbon],
        ["Gemini 4 Neon", "November 19, 2026", *neon, "About 315", "About 1,575"],
        ["Gemini 4 Neon", "January 12, 2027", *neon, "About 394", "About 1,575"],
    ]
