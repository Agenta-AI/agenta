"""What `ee.src.main` loads and registers in the agent profile. The routes of both
profiles are tested in `oss/tests/pytest/unit/test_api_profile.py`."""

import json
import subprocess
import sys

from oss.tests.pytest.utils.api_profile import API_DIR, profile_environment


# The profile is read once at import, so the check needs a new interpreter.
_SCRIPT = """
import json, sys
from fastapi import FastAPI
import ee.src.main as ee
from ee.src.core.access.entitlements import service as entitlements
from ee.src.core.accounts import service as accounts
from ee.src.core.fraud import service as fraud

app = ee.extend_app_schema(ee.extend_main(FastAPI(openapi_tags=[])))
result = {
    "tags": [tag["name"] for tag in app.openapi()["tags"]],
    "disabled_modules": sorted(
        name for name in sys.modules
        if name.startswith((
            "ee.src.apis.fastapi.billing",
            "ee.src.apis.fastapi.wallets",
            "ee.src.dbs.postgres.wallets.dao",
            "ee.src.dbs.redis.wallets",
        ))
    ),
    "registered": {
        "plans": entitlements._subscriptions_service_singleton is ee.subscription_service,
        "meters": entitlements._meters_service_singleton is ee.meters_service,
        "fraud": fraud._fraud_service is ee.fraud_service,
        "accounts": accounts._account_tombstones_service is not None,
    },
}
result["hold_available"] = callable(ee.fraud_service.wallets_service.hold)
print(json.dumps(result))
"""


def test_agent_profile_loads_no_disabled_product_and_keeps_account_services():
    result = subprocess.run(
        [sys.executable, "-c", _SCRIPT],
        cwd=API_DIR,
        env={**profile_environment(), "AGENTA_API_PROFILE": "agent"},
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
    )
    assert result.returncode == 0, result.stderr[-4000:]
    composed = json.loads(result.stdout.strip().splitlines()[-1])

    assert composed["hold_available"]
    assert composed["tags"] == ["Access"]
    assert composed["disabled_modules"] == []
    assert composed["registered"] == {
        "plans": True,
        "meters": True,
        "fraud": True,
        "accounts": True,
    }
