"""The deployment-wide auth counters, against a running API, across distinct client
inputs. At most the configured value passes; the requests after it are refused.

The test needs an API started with small limits, so it runs only when
AGENTA_TEST_AUTH_TOTAL_LIMITS is set. Give it the values the API runs with:

    AGENTA_AUTH_TOTAL_DISCOVER_PER_WINDOW
    AGENTA_AUTH_TOTAL_CODE_REQUESTS_PER_WINDOW
    AGENTA_AUTH_TOTAL_CODE_ENTRIES_PER_WINDOW
    AGENTA_AUTH_TOTAL_SIGNUPS_EMAIL_PASSWORD_PER_WINDOW
    AGENTA_AUTH_TOTAL_SIGNUPS_ADMIN_PER_WINDOW

An API has either the e-mail code routes or the e-mail and password routes, after its
e-mail settings. The tests of the routes it does not have are skipped.

The counters stay in Redis for their window, so a second run in the same window meets
the limit earlier. The test checks only that no more than the limit passes and that the
requests after it are refused.
"""

import os
from uuid import uuid4

import pytest
import requests

from utils.constants import BASE_TIMEOUT

pytestmark = pytest.mark.skipif(
    not os.getenv("AGENTA_TEST_AUTH_TOTAL_LIMITS"),
    reason="needs an API started with small total auth limits",
)


def _limit(name: str) -> int:
    value = os.getenv(name)
    assert value, f"{name} must be set to the value the API runs with"
    return int(value)


# Addresses from the three IPv4 ranges that are reserved for documentation.
_DOCUMENTATION_NETS = ("192.0.2", "198.51.100", "203.0.113")


def _ip(n: int) -> str:
    n %= 750
    return f"{_DOCUMENTATION_NETS[n // 250]}.{n % 250 + 1}"


def _statuses(send, count: int) -> list[int]:
    statuses = [send(n).status_code for n in range(count)]
    if statuses[0] == 404:
        pytest.skip("this API does not have the route")
    return statuses


def _assert_limit_holds(statuses: list[int], limit: int, ok: set[int]) -> None:
    passed = [status for status in statuses if status in ok]
    refused = [status for status in statuses if status == 429]
    assert len(passed) <= limit, statuses
    assert refused, statuses
    # Once the limit refuses, it refuses every later request in the window.
    first_refusal = statuses.index(429)
    assert all(status == 429 for status in statuses[first_refusal:]), statuses
    assert len(passed) + len(refused) == len(statuses), statuses


def test_discover_meets_the_limit_from_many_ips(ag_env):
    limit = _limit("AGENTA_AUTH_TOTAL_DISCOVER_PER_WINDOW")
    run = uuid4().hex[:8]

    def send(n):
        return requests.post(
            f"{ag_env['api_url']}/auth/discover",
            json={"email": f"discover-{run}-{n}@example.com"},
            headers={"X-Forwarded-For": _ip(n)},
            timeout=BASE_TIMEOUT,
        )

    _assert_limit_holds(_statuses(send, limit + 2), limit, ok={200})


def test_code_entries_meet_the_limit_from_many_ips(ag_env):
    # Only entries for a code that exists count, so the test asks for two codes and
    # enters wrong codes on them in turn. It runs before the code request test, which
    # it leaves two requests of its budget.
    limit = _limit("AGENTA_AUTH_TOTAL_CODE_ENTRIES_PER_WINDOW")
    run = uuid4().hex[:8]
    devices = []
    for n in range(2):
        response = requests.post(
            f"{ag_env['api_url']}/auth/signinup/code",
            json={"email": f"entry-{run}-{n}@example.com"},
            headers={"X-Forwarded-For": _ip(600 + n), "rid": "passwordless"},
            timeout=BASE_TIMEOUT,
        )
        if response.status_code == 404:
            pytest.skip("this API does not have the route")
        assert response.status_code == 200, response.text
        devices.append(response.json())

    def send(n):
        device = devices[n % 2]
        return requests.post(
            f"{ag_env['api_url']}/auth/signinup/code/consume",
            json={
                "deviceId": device["deviceId"],
                "preAuthSessionId": device["preAuthSessionId"],
                "userInputCode": "000000",
            },
            headers={"X-Forwarded-For": _ip(450 + n), "rid": "passwordless"},
            timeout=BASE_TIMEOUT,
        )

    _assert_limit_holds(_statuses(send, limit + 1), limit, ok={200})


def test_code_requests_meet_the_limit_from_many_ips(ag_env):
    limit = _limit("AGENTA_AUTH_TOTAL_CODE_REQUESTS_PER_WINDOW")
    run = uuid4().hex[:8]

    def send(n):
        return requests.post(
            f"{ag_env['api_url']}/auth/signinup/code",
            json={"email": f"code-{run}-{n}@example.com"},
            headers={"X-Forwarded-For": _ip(300 + n), "rid": "passwordless"},
            timeout=BASE_TIMEOUT,
        )

    _assert_limit_holds(_statuses(send, limit + 2), limit, ok={200})


def test_password_sign_up_meets_the_limit_from_many_addresses(ag_env):
    limit = _limit("AGENTA_AUTH_TOTAL_SIGNUPS_EMAIL_PASSWORD_PER_WINDOW")
    run = uuid4().hex[:8]

    def send(n):
        return requests.post(
            f"{ag_env['api_url']}/auth/signup",
            json={
                "formFields": [
                    {"id": "email", "value": f"signup-{run}-{n}@example.com"},
                    {"id": "password", "value": f"Pw-{uuid4().hex}-9a"},
                ]
            },
            headers={"X-Forwarded-For": _ip(150 + n), "rid": "emailpassword"},
            timeout=BASE_TIMEOUT,
        )

    _assert_limit_holds(_statuses(send, limit + 2), limit, ok={200})


def test_admin_route_meets_the_limit_from_many_addresses(admin_api):
    limit = _limit("AGENTA_AUTH_TOTAL_SIGNUPS_ADMIN_PER_WINDOW")
    run = uuid4().hex[:8]

    def send(n):
        return admin_api(
            "POST",
            "/admin/simple/accounts/users/",
            json={"user": {"email": f"admin-{run}-{n}@example.com"}},
        )

    _assert_limit_holds(_statuses(send, limit + 2), limit, ok={200, 201})
