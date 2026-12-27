"""The `run_configuration_digest` claim: signed at the invoke, compared by the permission
check for `edit_workflows`, and never carried to another credential."""

import pytest
from jwt import decode, encode
from starlette.requests import Request

from oss.src.apis.fastapi.access.router import Deny, verify_permission_checks
from oss.src.core.access.context import reset_request_access, set_request_access
from oss.src.core.access.dtos import Decision, DecisionReason
from oss.src.core.access.permissions.types import Permission
from oss.src.middlewares import auth
from oss.src.apis.fastapi.access import router as access_router
from oss.src.utils.context import reset_auth_context, set_auth_context
from oss.src.utils.exceptions import InternalServerErrorException
from oss.tests.pytest.utils.principals import make_envelope, make_request_access

SECRET_KEY = "unit-test-secret-key-with-32-bytes"
DIGEST = "ab" * 32
OTHER = "cd" * 32


def _request() -> Request:
    return Request(
        {
            "type": "http",
            "method": "GET",
            "path": "/access/permissions/check",
            "headers": [],
            "query_string": b"",
            "scheme": "http",
            "server": ("testserver", 80),
            "root_path": "",
        }
    )


@pytest.fixture(autouse=True)
def signing_key(monkeypatch):
    monkeypatch.setattr(auth, "_SECRET_TOKEN_KEY", SECRET_KEY)


async def _token(digest):
    envelope = make_envelope()
    return await auth.sign_secret_token(
        run_deadline=None,
        user_id=str(envelope.authority.principal.id),
        project_id=str(envelope.authority.project_id),
        organization_id=str(envelope.authority.organization_id),
        envelope=envelope,
        run_configuration_digest=digest,
    )


async def _verified(token):
    request = _request()
    await auth.verify_secret_token(request=request, secret_token=token)
    return request


async def test_the_claim_survives_sign_and_verify():
    request = await _verified(await _token(DIGEST))
    assert auth.runs_signed_configuration(request, digest=DIGEST)
    for digest in (OTHER, DIGEST.upper(), DIGEST[:-1], "", None):
        assert not auth.runs_signed_configuration(request, digest=digest)


async def test_a_credential_without_the_claim_proves_nothing():
    request = await _verified(await _token(None))
    for digest in (DIGEST, "None", "", None):
        assert not auth.runs_signed_configuration(request, digest=digest)
    assert not auth.runs_signed_configuration(_request(), digest=DIGEST)


@pytest.mark.parametrize("value", ["", "x", DIGEST.upper(), DIGEST + "0", 1, [DIGEST]])
async def test_a_malformed_claim_refuses_the_credential(value):
    with pytest.raises(InternalServerErrorException):
        await _token(value)
    payload = decode(await _token(DIGEST), SECRET_KEY, algorithms=["HS256"])
    payload["run_configuration_digest"] = value
    with pytest.raises(auth.UnauthorizedException):
        await _verified(
            encode(
                payload,
                SECRET_KEY,
                algorithm="HS256",
                headers={"kid": "secret-token-1"},
            )
        )


async def test_a_changed_claim_breaks_the_signature():
    payload = decode(await _token(DIGEST), SECRET_KEY, algorithms=["HS256"])
    payload["run_configuration_digest"] = OTHER
    forged = encode(
        payload,
        "another-secret-key-with-32-bytes!",
        algorithm="HS256",
        headers={"kid": "secret-token-1"},
    )
    with pytest.raises(auth.UnauthorizedException):
        await _verified(forged)


class _AccessService:
    def __init__(self, *held):
        self.held = held
        self.asked = []

    async def check_request(self, *, access, action, project_id):
        self.asked.append(action)
        return Decision(
            allowed=action in self.held, reason=DecisionReason.MISSING_CAPABILITY
        )


async def _check(
    monkeypatch,
    *held,
    signed=DIGEST,
    sent=DIGEST,
    action="edit_workflows",
    resource_type="service",
    credential_kind="run_credential",
):
    request = await _verified(await _token(signed))
    service = _AccessService(*held)
    monkeypatch.setattr(access_router, "get_access_service", lambda: service)
    access = set_request_access(
        make_request_access(envelope=make_envelope(), credential_kind=credential_kind)
    )
    context = set_auth_context(auth._build_auth_context_from_state(request))
    try:
        await verify_permission_checks(
            request,
            action=action,
            resource_type=resource_type,
            configuration_digest=sent,
        )
    finally:
        reset_auth_context(context)
        reset_request_access(access)
    return service.asked


async def test_the_signed_configuration_needs_the_run_permission_only(monkeypatch):
    asked = await _check(monkeypatch, Permission.RUN_SERVICE)
    assert asked == [Permission.RUN_SERVICE]


async def test_the_signed_configuration_still_needs_the_run_permission(monkeypatch):
    with pytest.raises(Deny):
        await _check(monkeypatch)


@pytest.mark.parametrize(
    "case",
    [
        {"sent": OTHER},
        {"sent": None},
        {"sent": ""},
        {"signed": None},
        {"signed": None, "sent": None},
        {"credential_kind": "bearer_session"},
        {"credential_kind": "api_key"},
        {"action": "edit_environments"},
        {"action": "edit_evaluators"},
    ],
)
async def test_every_other_check_asks_for_the_action_itself(monkeypatch, case):
    with pytest.raises(Deny):
        await _check(monkeypatch, Permission.RUN_SERVICE, **case)
    action = Permission(case.get("action", "edit_workflows"))
    assert await _check(monkeypatch, action, **case) == [action]


async def test_the_digest_counts_for_the_service_resource_only(monkeypatch):
    with pytest.raises(Deny):
        await _check(monkeypatch, Permission.RUN_SERVICE, resource_type="workflow")


def test_no_other_mint_writes_the_claim():
    """Only the invoke reads the revision it signs. A renewal must not copy the claim."""
    from pathlib import Path

    root = Path(auth.__file__).parents[2]
    writers = [
        path.relative_to(root).as_posix()
        for base in (root / "src", root.parent / "ee" / "src")
        for path in base.rglob("*.py")
        if "run_configuration_digest=" in path.read_text()
    ]
    assert writers == ["src/core/workflows/service.py"]
