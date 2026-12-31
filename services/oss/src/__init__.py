from os import getenv
from typing import Optional

_FALSY_VALUES = frozenset({"false", "0", "no", "off"})


def parse_forward_user_runs(raw: Optional[str]) -> bool:
    if raw is None:
        return True
    return raw.strip().lower() not in _FALSY_VALUES


FORWARD_USER_RUNS: bool = parse_forward_user_runs(
    getenv("AGENTA_SERVICES_FORWARD_USER_RUNS")
)


def forward_user_runs_enabled() -> bool:
    return FORWARD_USER_RUNS
