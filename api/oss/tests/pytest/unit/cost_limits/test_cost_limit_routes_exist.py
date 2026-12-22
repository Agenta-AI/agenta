"""The API process counts cost limits: the middleware is registered inside the auth
middleware, and every route in `COST_LIMIT_ROUTES` names a route the API really serves, so
a renamed route cannot leave its cost unlimited without a test failing."""

import os
import subprocess
import sys
from pathlib import Path

API_DIR = Path(__file__).resolve().parents[5]


def check_routes_are_served() -> None:
    """Run in a fresh interpreter, as the API process starts: the API module builds the
    app at import time. Prints the cost routes no API route serves."""
    from unittest.mock import patch  # noqa: PLC0415

    from starlette.routing import Match  # noqa: PLC0415

    from oss.src.core.cost_limits.types import COST_LIMIT_ROUTES  # noqa: PLC0415

    with patch("alembic.script.ScriptDirectory.from_config", return_value=object()):
        from entrypoints.routers import app  # noqa: PLC0415

    def served(method: str, path: str) -> bool:
        for candidate in (path, path + "/"):
            scope = {"type": "http", "method": method.upper(), "path": candidate}
            if any(route.matches(scope)[0] == Match.FULL for route in app.routes):
                return True
        return False

    unserved = [
        (method, path)
        for method, path, _ in COST_LIMIT_ROUTES
        if not served(
            method, path.replace("/**", "/x/v1/chat/completions").replace("{}", "x")
        )
    ]
    print(f"UNSERVED={unserved}")
    # The runner's turn admission, where `sandbox_turns` counts, with the wallet off (the
    # default here): served when the cost limits are on, absent when they are off.
    print(f"TURN_ADMISSION_SERVED={served('post', '/wallets/sandboxes/admit')}")

    from oss.src.middlewares.auth import auth_middleware  # noqa: PLC0415
    from oss.src.middlewares.cost_limits import cost_limits_middleware  # noqa: PLC0415

    # `user_middleware[0]` runs first. The cost limits must run after auth sets the ids.
    dispatches = [m.kwargs.get("dispatch") for m in app.user_middleware]
    print(
        "COST_AFTER_AUTH="
        + str(
            cost_limits_middleware in dispatches
            and dispatches.index(auth_middleware)
            < dispatches.index(cost_limits_middleware)
        )
    )


def _startup(cost_limits: str) -> str:
    result = subprocess.run(
        [
            sys.executable,
            "-c",
            "from oss.tests.pytest.unit.cost_limits.test_cost_limit_routes_exist "
            "import check_routes_are_served; check_routes_are_served()",
        ],
        cwd=API_DIR,
        env={
            **os.environ,
            "AGENTA_API_COST_LIMITS_ENABLED": cost_limits,
            "AGENTA_WALLETS_ENABLED": "false",
        },
        capture_output=True,
        text=True,
        timeout=180,
    )
    assert result.returncode == 0, result.stderr[-4000:]
    return result.stdout


def test_the_api_counts_every_cost_limit_route_after_auth():
    stdout = _startup("true")

    assert "UNSERVED=[]" in stdout, stdout[-4000:]
    assert "COST_AFTER_AUTH=True" in stdout, stdout[-4000:]
    assert "TURN_ADMISSION_SERVED=True" in stdout, stdout[-4000:]


def test_without_wallet_or_cost_limits_the_api_serves_no_turn_admission():
    stdout = _startup("false")

    assert "TURN_ADMISSION_SERVED=False" in stdout, stdout[-4000:]
