"""Our price list for platform-funded (`builtin`) usage: gateway calls, sandbox time and
managed tool actions.

Integer micro-dollars throughout, per million tokens, per request, or per resource-hour. A price change is a
change to this file, reviewed and approved by product; nothing else sets a price.

The mock provider's token rates and the request rates are SYNTHETIC and are not approved
prices: the mock serves only behind `env.mock_gateways.enabled`. A real `builtin` provider
brings its own rows, with their source and date, as the `agenta` and sandbox rows do.
"""

from datetime import date, datetime, timezone
from decimal import ROUND_CEILING, Decimal
from hashlib import sha256
from typing import Dict, List, Optional, Tuple

from orjson import OPT_SORT_KEYS, dumps
from pydantic import BaseModel, Field, model_validator

from ee.src.core.measurements.components import ACTION_CALLS, ACTION_RESULTS


class TokenRates(BaseModel):
    """A price for one million tokens of each kind, in micro-dollars."""

    input_musd_per_million: int
    cache_read_musd_per_million: int
    cache_write_musd_per_million: int
    output_musd_per_million: int


class DatedVendorRates(BaseModel):
    """The vendor's list price for one model, from 00:00 UTC on `effective_from`."""

    effective_from: date
    vendor_rates: TokenRates


class RequestRates(BaseModel):
    """A flat price per call, for a plane that is not priced by tokens (MCP)."""

    musd_per_request: int


class SandboxRates(BaseModel):
    """Our price for one hour of each resource a running sandbox has, in micro-dollars.
    Charged per second of the hour."""

    vcpu_musd_per_hour: int
    memory_gib_musd_per_hour: int


class ActionRates(BaseModel):
    """Our price for one managed tool action: a price per billable unit, and for a count
    that varies per call, the most units one call is charged. The cap is required for a
    per-result price, because admission refuses a call its organization cannot pay at
    worst."""

    unit: str  # the component key priced
    musd_per_unit: int = Field(gt=0)
    max_units_per_call: Optional[int] = Field(default=None, gt=0)

    @model_validator(mode="after")
    def _per_result_is_capped(self) -> "ActionRates":
        if self.unit == ACTION_RESULTS and self.max_units_per_call is None:
            raise ValueError("a per-result rate needs max_units_per_call")
        return self


_MOCK_RATES = TokenRates(
    input_musd_per_million=1_000_000,  # $1.00 / M
    cache_read_musd_per_million=100_000,  # $0.10 / M
    cache_write_musd_per_million=1_250_000,  # $1.25 / M
    output_musd_per_million=4_000_000,  # $4.00 / M
)

# A row holds the vendor's list price; what we bill is that times VENDOR_MARKUP, derived by
# `billed_rates()`. A known vendor change is a new row from the vendor's date: Google gives
# no hour, so a row starts at 00:00 UTC and bills a new price up to one day early, never late.
VENDOR_MARKUP = Decimal("1.05")

# Our models: Gemini on Agenta's Vertex AI account, global endpoint.
# Source: cloud.google.com/gemini-enterprise-agent-platform/generative-ai/pricing. A cache
# write is priced as fresh input where Vertex lists no write price. From 2027-01-12 Vertex
# lists one, 1.25x input, for Gemini 4 Hydrogen and later models; it lists none ("N/A") for
# the older Argon and Carbon (read 2026-12-25). The gateway calls the `global` location; a
# non-global location lists 10% higher and is not priced here.

# Gemini 3.7 Flash and 3.8 Flash, per million tokens: $0.75 input, $0.075 cached input,
# $3.75 output (response and reasoning) "through December 31, 2026" (read 2026-10-02), and
# $1.50 / $0.15 / $7.50 "starting January 1, 2027" (read 2026-12-01).
_GEMINI_FLASH_ROWS = [
    DatedVendorRates(
        effective_from=date(2026, 10, 2),
        vendor_rates=TokenRates(
            input_musd_per_million=750_000,
            cache_read_musd_per_million=75_000,
            cache_write_musd_per_million=750_000,  # priced as input
            output_musd_per_million=3_750_000,
        ),
    ),
    DatedVendorRates(
        effective_from=date(2027, 1, 1),
        vendor_rates=TokenRates(
            input_musd_per_million=1_500_000,
            cache_read_musd_per_million=150_000,
            cache_write_musd_per_million=1_500_000,  # priced as input
            output_musd_per_million=7_500_000,
        ),
    ),
]

# Gemini 4 Hydrogen, read 2026-11-19: $1.50 input, $0.075 cached input, $7.50 output
# (response and reasoning) per million tokens. Cache write $1.875 "effective January 12,
# 2027" (read 2026-12-25).
_GEMINI_HYDROGEN_ROWS = [
    DatedVendorRates(
        effective_from=date(2026, 11, 19),
        vendor_rates=TokenRates(
            input_musd_per_million=1_500_000,
            cache_read_musd_per_million=75_000,
            cache_write_musd_per_million=1_500_000,  # priced as input
            output_musd_per_million=7_500_000,
        ),
    ),
    DatedVendorRates(
        effective_from=date(2027, 1, 12),
        vendor_rates=TokenRates(
            input_musd_per_million=1_500_000,
            cache_read_musd_per_million=75_000,
            cache_write_musd_per_million=1_875_000,
            output_musd_per_million=7_500_000,
        ),
    ),
]

# Gemini 4 Neon, read 2026-11-19: $3 input, $0.15 cached input, $15 output (response and
# reasoning) per million tokens. Cache write $3.75 "effective January 12, 2027" (read
# 2026-12-25).
_GEMINI_NEON_ROWS = [
    DatedVendorRates(
        effective_from=date(2026, 11, 19),
        vendor_rates=TokenRates(
            input_musd_per_million=3_000_000,
            cache_read_musd_per_million=150_000,
            cache_write_musd_per_million=3_000_000,  # priced as input
            output_musd_per_million=15_000_000,
        ),
    ),
    DatedVendorRates(
        effective_from=date(2027, 1, 12),
        vendor_rates=TokenRates(
            input_musd_per_million=3_000_000,
            cache_read_musd_per_million=150_000,
            cache_write_musd_per_million=3_750_000,
            output_musd_per_million=15_000_000,
        ),
    ),
]

# Gemini 4 Argon and Gemini 4 Carbon, one price for both, "$4.00 starting December 1, 2026"
# (aistudio.google.com/docs/pricing, read 2026-12-01): $4 input, $0.20 cached input, $20
# output (response and reasoning) per million tokens.
_GEMINI_ARGON_CARBON_ROWS = [
    DatedVendorRates(
        effective_from=date(2026, 12, 1),
        vendor_rates=TokenRates(
            input_musd_per_million=4_000_000,
            cache_read_musd_per_million=200_000,
            cache_write_musd_per_million=4_000_000,  # priced as input
            output_musd_per_million=20_000_000,
        ),
    ),
]

_MOCK_ROWS = [
    DatedVendorRates(effective_from=date(2026, 1, 1), vendor_rates=_MOCK_RATES)
]

# Keyed by the gateway's own vocabulary: (provider, model) as the producer writes them
# into `resource_locator`. Each list is sorted by `effective_from`.
VENDOR_TOKEN_RATES: Dict[Tuple[str, str], List[DatedVendorRates]] = {
    ("agenta", "google/gemini-3.7-flash"): _GEMINI_FLASH_ROWS,
    ("agenta", "google/gemini-3.8-flash"): _GEMINI_FLASH_ROWS,
    ("agenta", "google/gemini-4-hydrogen"): _GEMINI_HYDROGEN_ROWS,
    ("agenta", "google/gemini-4-argon"): _GEMINI_ARGON_CARBON_ROWS,
    ("agenta", "google/gemini-4-carbon"): _GEMINI_ARGON_CARBON_ROWS,
    ("agenta", "google/gemini-4-neon"): _GEMINI_NEON_ROWS,
    **{
        ("mock", model): _MOCK_ROWS
        for model in ("mock/echo", "gpt-5.5", "claude-sonnet-5")
    },
}

# Keyed by MCP server, the key the MCP plane writes into `resource_locator`. Carried over
# from the Wave 1 fixture so a `builtin` MCP call still charges what it did.
REQUEST_RATES: Dict[str, RequestRates] = {
    "agenta": RequestRates(musd_per_request=50),
}


# Keyed by sandbox provider: the key the runner's usage report writes into
# `resource_locator`. Every plan pays the same rate (decided 2026-10-06; Business no longer
# has its own). Daytona's list price (daytona.io/pricing, read 2026-09-26) is $0.0504 per
# vCPU-hour and $0.0162 per GiB-hour of memory, billed per second; ours is that times 3.
# Disk is not charged: our sandboxes use 5 GiB, inside Daytona's 5 free GiB. Only running
# seconds are metered, so a stopped sandbox's disk is not charged either.
SANDBOX_RATES: Dict[str, SandboxRates] = {
    "daytona": SandboxRates(
        vcpu_musd_per_hour=151_200,  # 50_400 x 3
        memory_gib_musd_per_hour=48_600,  # 16_200 x 3
    ),
}


# Keyed by managed action key. SYNTHETIC, like the token rates: both actions are mocks
# behind `env.mock_gateways.enabled`.
ACTION_RATES: Dict[str, ActionRates] = {
    # $0.02 per successful enrichment.
    "mock.enrich_person": ActionRates(unit=ACTION_CALLS, musd_per_unit=20_000),
    # $0.002 per company returned, at most ten charged per search.
    "mock.search_companies": ActionRates(
        unit=ACTION_RESULTS, musd_per_unit=2_000, max_units_per_call=10
    ),
}


def billed_rates(vendor_rates: TokenRates) -> TokenRates:
    """Each field times VENDOR_MARKUP, rounded up to a whole micro-dollar."""
    return TokenRates(
        **{
            field: int(
                (Decimal(value) * VENDOR_MARKUP).to_integral_value(ROUND_CEILING)
            )
            for field, value in vendor_rates.model_dump().items()
        }
    )


def _version() -> str:
    """Derived from the table itself, so a rate cannot change without the version that
    every debit carries changing with it."""
    table = {
        "tokens": {
            f"{provider}:{model}": [
                {
                    "effective_from": row.effective_from.isoformat(),
                    "rates": billed_rates(row.vendor_rates).model_dump(),
                }
                for row in rows
            ]
            for (provider, model), rows in VENDOR_TOKEN_RATES.items()
        },
        "requests": {
            server: rates.model_dump() for server, rates in REQUEST_RATES.items()
        },
        "sandboxes": {
            provider: rates.model_dump() for provider, rates in SANDBOX_RATES.items()
        },
        "actions": {
            action: rates.model_dump() for action, rates in ACTION_RATES.items()
        },
    }
    return "rc-" + sha256(dumps(table, option=OPT_SORT_KEYS)).hexdigest()[:12]


RATE_CARD_VERSION = _version()


def token_rates_for(*, provider: str, model: str, at: datetime) -> Optional[TokenRates]:
    """The billed rates for one model at the time `at`: those of the latest row that
    starts on or before `at`'s UTC day. The first row also covers every earlier day, so a
    late or clock-skewed measurement of a known model is still charged. None when the card
    does not price the model."""
    rows = VENDOR_TOKEN_RATES.get((provider, model))
    if not rows:
        return None
    day = at.astimezone(timezone.utc).date()
    in_effect = [row for row in rows if row.effective_from <= day] or rows[:1]
    return billed_rates(in_effect[-1].vendor_rates)


def request_rates_for(*, server: str) -> Optional[RequestRates]:
    """The per-request rate for one MCP server, or None when the card does not price it."""
    return REQUEST_RATES.get(server)


def sandbox_rates_for(*, provider: str) -> Optional[SandboxRates]:
    """The per-hour resource rates for one sandbox provider, or None when unpriced."""
    return SANDBOX_RATES.get(provider)


def action_rates_for(*, action: str) -> Optional[ActionRates]:
    """The rates for one managed action, or None when the card does not price it."""
    return ACTION_RATES.get(action)
