"""Start each API profile in a fresh interpreter with explicit deployment settings."""

import os
from pathlib import Path

API_DIR = Path(__file__).resolve().parents[4]

_PROFILE_SETTINGS = {
    "AGENTA_ACCESS_DEFAULT_PLAN",
    "AGENTA_ACCESS_DEFAULT_PLAN_OVERLAY",
    "AGENTA_ACCESS_PLANS",
    "AGENTA_API_COST_LIMITS_ENABLED",
    "AGENTA_API_PROFILE",
    "AGENTA_LICENSE_KEY",
    "AGENTA_WALLETS_ENABLED",
    "STRIPE_API_KEY",
}


def profile_environment() -> dict[str, str]:
    return {k: v for k, v in os.environ.items() if k not in _PROFILE_SETTINGS}
