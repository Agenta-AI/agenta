"""Compare the billed rate card with the vendor's list price for the next 30 days.

Run from the `api` folder, so the rate card imports with the API's own environment:

    cd api && uv run --no-sync python ../.agents/skills/sync-model-catalog/check_rate_card.py --out <file.json>

For each rate card model and each day from today to today + 30, the vendor price comes from
models.dev v2, with its date rules applied for that day on the global region, standard tier,
no batch. A finding is reported on the first day of each gap, and again when the gap changes:

- `below_cost`: today, a billed field is below vendor price x VENDOR_MARKUP.
- `below_cost_soon`: the same, from a later day in the window.
- `vendor_changed`: the row's `vendor_rates` differ from the vendor price that day.

The mock rows are synthetic and have no vendor; every other rate card model must be in
VENDOR_SOURCES, or the check stops.
"""

import argparse
import json
import sys
import urllib.request
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
from typing import Any, Dict, List, Optional

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "api"))

from ee.src.core.measurements.rate_card import (  # noqa: E402
    VENDOR_TOKEN_RATES,
    VENDOR_MARKUP,
    TokenRates,
    billed_rates,
)

MODELS_DEV_V2_URL = "https://models.dev/experimental/v2.0/api.json"
WINDOW_DAYS = 30

# Rate card (provider, model) -> models.dev v2 (provider, model). The `agenta` models run on
# Agenta's Vertex AI account, so the source is the `google-vertex` provider.
VENDOR_SOURCES = {
    ("agenta", "google/gemini-3.7-flash"): ("google-vertex", "gemini-3.7-flash"),
    ("agenta", "google/gemini-3.8-flash"): ("google-vertex", "gemini-3.8-flash"),
    ("agenta", "google/gemini-4-hydrogen"): ("google-vertex", "gemini-4-hydrogen"),
    ("agenta", "google/gemini-4-argon"): ("google-vertex", "gemini-4-argon"),
    ("agenta", "google/gemini-4-carbon"): ("google-vertex", "gemini-4-carbon"),
    ("agenta", "google/gemini-4-neon"): ("google-vertex", "gemini-4-neon"),
}

_SYNTHETIC_PROVIDERS = {"mock"}


def _holds(when: Dict[str, Any], context: Dict[str, Any]) -> bool:
    """Whether a models.dev v2 multiplier condition holds. An unknown condition stops the
    check, because guessing it could hide a price."""
    for key, test in when.items():
        if key == "not":
            if _holds(test, context):
                return False
        elif key == "any":
            if not any(_holds(item, context) for item in test):
                return False
        elif key == "all":
            if not all(_holds(item, context) for item in test):
                return False
        elif key in context:
            value = context[key]
            for op, expected in test.items():
                if key == "date":
                    # A date with a time part raises here instead of comparing as text.
                    expected = (
                        [date.fromisoformat(item) for item in expected]
                        if isinstance(expected, list)
                        else date.fromisoformat(expected)
                    )
                if op == "equals":
                    ok = value == expected
                elif op == "in":
                    ok = value in expected
                elif op in ("gte", "gt", "lte", "lt") and value is not None:
                    ok = {
                        "gte": value >= expected,
                        "gt": value > expected,
                        "lte": value <= expected,
                        "lt": value < expected,
                    }[op]
                else:
                    raise ValueError(f"unknown multiplier test {key}.{op}")
                if not ok:
                    return False
        else:
            raise ValueError(f"unknown multiplier condition {key!r}")
    return True


def _text_factor(factor: Any, path: List[str]) -> Decimal:
    """The factor a multiplier applies to one text price, at `path` under `cost.text`."""
    if isinstance(factor, (int, float)):
        return Decimal(str(factor))
    node = factor.get("text", 1)
    for step in path:
        if isinstance(node, (int, float)):
            break
        node = node.get(step, 1)
    return Decimal(str(node))


_FIELDS = {
    "input_musd_per_million": ["input", "price"],
    "cache_read_musd_per_million": ["input", "cache", "read"],
    "cache_write_musd_per_million": ["input", "cache", "write"],
    "output_musd_per_million": ["output", "price"],
}


def _with_overrides(block: Dict[str, Any], context: Dict[str, Any]) -> Dict[str, Any]:
    """An input or output block with its matching `overrides` applied. A condition the
    check does not know, such as a prompt size tier, stops the check."""
    for override in block.get("overrides", []):
        if _holds(override["when"], context):
            values = {k: v for k, v in override.items() if k != "when"}
            cache = {**block.get("cache", {}), **values.pop("cache", {})}
            block = {**block, **values, "cache": cache}
    return block


def _price(
    cost: Dict[str, Any],
    path: List[str],
    factors: List[Any],
    context: Dict[str, Any],
) -> Optional[int]:
    node: Any = _with_overrides(cost["text"].get(path[0], {}), context)
    for step in path[1:]:
        node = node.get(step) if isinstance(node, dict) else None
    if node is None:
        return None
    price = Decimal(str(node))
    for factor in factors:
        price *= _text_factor(factor, path)
    return int((price * 1_000_000).to_integral_value())


def vendor_rates_on(entry: Dict[str, Any], day: date) -> TokenRates:
    """The vendor's text price for one models.dev v2 model on one day, in micro-dollars
    per million tokens. A cache write with no vendor price is priced as input, as the
    rate card does."""
    cost = entry["cost"]
    context = {
        "date": day,
        "region": "global",
        "service_tier": None,
        "batch": False,
    }
    factors = [
        m["factor"] for m in cost.get("multipliers", []) if _holds(m["when"], context)
    ]
    prices = {
        field: _price(cost, path, factors, context) for field, path in _FIELDS.items()
    }
    if prices["cache_write_musd_per_million"] is None:
        prices["cache_write_musd_per_million"] = prices["input_musd_per_million"]
    missing = [field for field, price in prices.items() if price is None]
    if missing:
        raise ValueError(f"{entry['id']} has no vendor price for {missing}")
    return TokenRates(**prices)


def check(catalog: Dict[str, Any], today: date) -> List[Dict[str, Any]]:
    findings: List[Dict[str, Any]] = []
    for (provider, model), rows in VENDOR_TOKEN_RATES.items():
        if provider in _SYNTHETIC_PROVIDERS:
            continue
        source = VENDOR_SOURCES.get((provider, model))
        if source is None:
            raise ValueError(f"no vendor source for {provider}:{model}")
        entry = catalog[source[0]]["models"][source[1]]
        previous: Dict[str, Any] = {"below": {}, "changed": {}}
        for offset in range(WINDOW_DAYS + 1):
            day = today + timedelta(days=offset)
            in_effect = [row for row in rows if row.effective_from <= day]
            row = in_effect[-1] if in_effect else None
            vendor = vendor_rates_on(entry, day).model_dump()
            billed = billed_rates(row.vendor_rates).model_dump() if row else None
            row_vendor = row.vendor_rates.model_dump() if row else None
            below = {
                field: {
                    "vendor": vendor[field],
                    "billed": billed[field] if billed else None,
                }
                for field in vendor
                if billed is None or billed[field] < vendor[field] * VENDOR_MARKUP
            }
            changed = {
                field: {
                    "vendor": vendor[field],
                    "rate_card": row_vendor[field] if row_vendor else None,
                }
                for field in vendor
                if row_vendor is None or row_vendor[field] != vendor[field]
            }
            for key, kind, fields in (
                ("below", "below_cost" if offset == 0 else "below_cost_soon", below),
                ("changed", "vendor_changed", changed),
            ):
                # One finding where a gap starts or changes, so a second vendor change
                # inside the window is reported too.
                if fields and fields != previous[key]:
                    findings.append(
                        {
                            "kind": kind,
                            "provider": provider,
                            "model": model,
                            "date": day.isoformat(),
                            "fields": fields,
                        }
                    )
                previous[key] = fields
    return findings


def _load(source: Optional[str]) -> Dict[str, Any]:
    if source:
        return json.loads(Path(source).read_text(encoding="utf-8"))
    # The default urllib agent is refused (403).
    request = urllib.request.Request(
        MODELS_DEV_V2_URL, headers={"User-Agent": "check-rate-card"}
    )
    with urllib.request.urlopen(request, timeout=60) as response:
        return json.loads(response.read())


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", required=True, help="where to write the JSON report")
    parser.add_argument(
        "--source", help="a stored models.dev v2 file instead of the download"
    )
    parser.add_argument(
        "--today", type=date.fromisoformat, help="the first day, in UTC"
    )
    args = parser.parse_args()

    today = args.today or datetime.now(timezone.utc).date()
    findings = check(_load(args.source), today)
    report = {"date": today.isoformat(), "findings": findings}
    Path(args.out).write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(f"{len(findings)} finding(s), written to {args.out}")


if __name__ == "__main__":
    main()
