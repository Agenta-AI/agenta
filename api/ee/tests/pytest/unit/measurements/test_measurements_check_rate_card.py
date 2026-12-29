"""The cost check of the sync-model-catalog skill, on a stored models.dev v2 sample.

The sample (read 2026-12-01) holds the `google-vertex` cost blocks of the rate card's
models. Gemini 3.7 and 3.8 Flash carry a x2 multiplier from 2027-01-01.
Gemini 4 Hydrogen and Neon (read 2026-12-25) carry a cache write price from 2027-01-12.
"""

import copy
import importlib.util
import json
from datetime import date
from pathlib import Path

import pytest

from ee.src.core.measurements import rate_card

_SCRIPT = (
    Path(__file__).resolve().parents[6]
    / ".agents/skills/sync-model-catalog/check_rate_card.py"
)
_SAMPLE = json.loads(
    (Path(__file__).parent / "models_dev_v2_sample.json").read_text(encoding="utf-8")
)
_FLASH = ("agenta", "google/gemini-3.8-flash")


def _load_script():
    spec = importlib.util.spec_from_file_location("check_rate_card", _SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


check_rate_card = _load_script()


@pytest.fixture
def flash_without_the_2027_row(monkeypatch):
    monkeypatch.setitem(
        rate_card.VENDOR_TOKEN_RATES, _FLASH, rate_card.VENDOR_TOKEN_RATES[_FLASH][:1]
    )


def test_the_vendor_price_applies_the_date_rule():
    flash = _SAMPLE["google-vertex"]["models"]["gemini-3.8-flash"]

    # $0.75 / $0.075 / $3.75 through 2026; x2 from 2027-01-01. No cache write price, so
    # a write is priced as input.
    assert check_rate_card.vendor_rates_on(
        flash, date(2026, 12, 31)
    ) == rate_card.TokenRates(
        input_musd_per_million=750_000,
        cache_read_musd_per_million=75_000,
        cache_write_musd_per_million=750_000,
        output_musd_per_million=3_750_000,
    )
    assert check_rate_card.vendor_rates_on(
        flash, date(2027, 1, 1)
    ) == rate_card.TokenRates(
        input_musd_per_million=1_500_000,
        cache_read_musd_per_million=150_000,
        cache_write_musd_per_million=1_500_000,
        output_musd_per_million=7_500_000,
    )


@pytest.mark.parametrize(
    "today", [date(2026, 12, 1), date(2026, 12, 5), date(2027, 1, 5)]
)
def test_nothing_to_report_when_the_rate_card_has_the_vendor_rows(today):
    assert check_rate_card.check(_SAMPLE, today) == []


def test_a_known_increase_is_reported_from_its_date(flash_without_the_2027_row):
    findings = check_rate_card.check(_SAMPLE, date(2026, 12, 5))

    assert findings == [
        {
            "kind": "below_cost_soon",
            "provider": "agenta",
            "model": "google/gemini-3.8-flash",
            "date": "2027-01-01",
            "fields": {
                "input_musd_per_million": {"vendor": 1_500_000, "billed": 787_500},
                "cache_read_musd_per_million": {"vendor": 150_000, "billed": 78_750},
                "cache_write_musd_per_million": {
                    "vendor": 1_500_000,
                    "billed": 787_500,
                },
                "output_musd_per_million": {"vendor": 7_500_000, "billed": 3_937_500},
            },
        },
        {
            "kind": "vendor_changed",
            "provider": "agenta",
            "model": "google/gemini-3.8-flash",
            "date": "2027-01-01",
            "fields": {
                "input_musd_per_million": {"vendor": 1_500_000, "rate_card": 750_000},
                "cache_read_musd_per_million": {
                    "vendor": 150_000,
                    "rate_card": 75_000,
                },
                "cache_write_musd_per_million": {
                    "vendor": 1_500_000,
                    "rate_card": 750_000,
                },
                "output_musd_per_million": {
                    "vendor": 7_500_000,
                    "rate_card": 3_750_000,
                },
            },
        },
    ]


@pytest.mark.parametrize(
    "today, kinds",
    [
        (date(2026, 12, 1), []),  # 2027-01-01 is 31 days ahead: outside the window
        (date(2026, 12, 2), ["below_cost_soon", "vendor_changed"]),  # day 30
        (date(2027, 1, 1), ["below_cost", "vendor_changed"]),  # today
    ],
)
def test_the_window_is_today_and_the_next_30_days(
    flash_without_the_2027_row, today, kinds
):
    findings = check_rate_card.check(_SAMPLE, today)

    assert [f["kind"] for f in findings] == kinds
    assert {f["date"] for f in findings} <= {"2027-01-01"}


def test_a_rate_card_model_without_a_vendor_source_stops_the_check(monkeypatch):
    monkeypatch.setitem(
        rate_card.VENDOR_TOKEN_RATES,
        ("agenta", "google/gemini-5"),
        rate_card.VENDOR_TOKEN_RATES[_FLASH],
    )

    with pytest.raises(ValueError, match="no vendor source"):
        check_rate_card.check(_SAMPLE, date(2026, 12, 5))


def _with_flash_rule(rule):
    catalog = copy.deepcopy(_SAMPLE)
    catalog["google-vertex"]["models"]["gemini-3.8-flash"]["cost"][
        "multipliers"
    ].append(rule)
    return catalog


def test_a_second_change_inside_the_window_is_reported_too():
    # A further x1.5 from 2027-01-20 on top of the x2 from 2027-01-01: $2.25 input,
    # $0.225 cached input, $11.25 output. The 2027-01-01 row covers the first change.
    catalog = _with_flash_rule(
        {"when": {"date": {"gte": "2027-01-20"}}, "factor": {"text": 1.5}}
    )

    findings = check_rate_card.check(catalog, date(2026, 12, 25))

    assert findings == [
        {
            "kind": "below_cost_soon",
            "provider": "agenta",
            "model": "google/gemini-3.8-flash",
            "date": "2027-01-20",
            "fields": {
                "input_musd_per_million": {"vendor": 2_250_000, "billed": 1_575_000},
                "cache_read_musd_per_million": {"vendor": 225_000, "billed": 157_500},
                "cache_write_musd_per_million": {
                    "vendor": 2_250_000,
                    "billed": 1_575_000,
                },
                "output_musd_per_million": {
                    "vendor": 11_250_000,
                    "billed": 7_875_000,
                },
            },
        },
        {
            "kind": "vendor_changed",
            "provider": "agenta",
            "model": "google/gemini-3.8-flash",
            "date": "2027-01-20",
            "fields": {
                "input_musd_per_million": {
                    "vendor": 2_250_000,
                    "rate_card": 1_500_000,
                },
                "cache_read_musd_per_million": {
                    "vendor": 225_000,
                    "rate_card": 150_000,
                },
                "cache_write_musd_per_million": {
                    "vendor": 2_250_000,
                    "rate_card": 1_500_000,
                },
                "output_musd_per_million": {
                    "vendor": 11_250_000,
                    "rate_card": 7_500_000,
                },
            },
        },
    ]


def test_a_date_rule_with_a_time_stops_the_check():
    catalog = _with_flash_rule(
        {"when": {"date": {"gte": "2027-01-20T08:00:00Z"}}, "factor": 2}
    )

    with pytest.raises(ValueError):
        check_rate_card.check(catalog, date(2026, 12, 25))


def test_a_dated_price_override_counts():
    # Input from 2027-01-20 set to $3, cached input to $0.30, before the x2 date rule:
    # $6 and $0.60 per million. Output keeps $7.50.
    catalog = copy.deepcopy(_SAMPLE)
    flash = catalog["google-vertex"]["models"]["gemini-3.8-flash"]
    flash["cost"]["text"]["input"]["overrides"] = [
        {"when": {"date": {"gte": "2027-01-20"}}, "price": 3, "cache": {"read": 0.3}}
    ]

    assert check_rate_card.vendor_rates_on(
        flash, date(2027, 1, 20)
    ) == rate_card.TokenRates(
        input_musd_per_million=6_000_000,
        cache_read_musd_per_million=600_000,
        cache_write_musd_per_million=6_000_000,
        output_musd_per_million=7_500_000,
    )


def test_a_prompt_size_override_stops_the_check():
    catalog = copy.deepcopy(_SAMPLE)
    flash = catalog["google-vertex"]["models"]["gemini-3.8-flash"]
    flash["cost"]["text"]["output"]["overrides"] = [
        {"when": {"context": {"gt": 200000}}, "price": 15}
    ]

    with pytest.raises(ValueError, match="context"):
        check_rate_card.vendor_rates_on(flash, date(2026, 12, 5))


def test_days_before_a_models_first_row_use_that_row(monkeypatch):
    # Flash's rows moved to start 2026-12-10 and 2027-01-01; the days 2026-12-05 to
    # 2026-12-09 use the first row, which equals the vendor price, so nothing is reported.
    first, second = rate_card.VENDOR_TOKEN_RATES[_FLASH]
    monkeypatch.setitem(
        rate_card.VENDOR_TOKEN_RATES,
        _FLASH,
        [first.model_copy(update={"effective_from": date(2026, 12, 10)}), second],
    )

    assert check_rate_card.check(_SAMPLE, date(2026, 12, 5)) == []
