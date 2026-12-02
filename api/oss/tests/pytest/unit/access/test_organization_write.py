"""`check_organization_write` (CONTRACT section 6): only a browser session of a human.
Every API key (personal, service, legacy) and every run credential, also one exchanged
from a key, is refused."""

from uuid import uuid4

import pytest

from oss.src.core.access.context import reset_request_access, set_request_access
from oss.src.core.access.permissions.service import check_organization_write
from oss.src.core.access.types import RequestAccessMissing
from oss.tests.pytest.utils.principals import make_envelope, make_request_access


def _access(*, kind: str, credential: str):
    return make_request_access(
        envelope=make_envelope(kind=kind, principal_id=uuid4()),
        credential_kind=credential,
    )


async def _check(access) -> bool:
    token = set_request_access(access)
    try:
        return await check_organization_write()
    finally:
        reset_request_access(token)


async def test_a_browser_session_of_a_human_may_write():
    assert await _check(_access(kind="human", credential="bearer_session")) is True


@pytest.mark.parametrize(
    "kind,credential",
    [
        ("human", "api_key"),  # a personal key
        ("service_account", "api_key"),  # a service key
        ("api_key", "api_key"),  # a legacy key
        ("human", "run_credential"),  # a person's run, or a key exchanged for one
        ("service_account", "run_credential"),
        ("installation", "run_credential"),
    ],
)
async def test_every_other_credential_is_refused(kind, credential):
    assert await _check(_access(kind=kind, credential=credential)) is False


async def test_no_request_access_is_a_programming_error():
    with pytest.raises(RequestAccessMissing):
        await check_organization_write()
