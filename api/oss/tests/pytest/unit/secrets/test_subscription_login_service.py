"""The subscription login state machine, over a fake runner and a fake vault row.

Two flows meet on the same row. A browser starts, polls, and cancels a device login. A run
pushes a refreshed login back, or reports that its login stopped working. The fake DAO
below stores through the real postgres mappings, so the JSON round trip is exercised too.
"""

import asyncio
from base64 import urlsafe_b64encode
from datetime import datetime, timedelta, timezone
from json import dumps as json_dumps, loads as json_loads
from typing import Optional
from unittest.mock import patch
from uuid import uuid4

import httpx
import pytest

from oss.src.core.secrets.dtos import CreateSecretDTO
from oss.src.core.secrets.enums import SubscriptionLoginState
from oss.src.core.secrets.claude_token import ClaudeTokenClient
from oss.src.core.secrets.services import VaultService
from oss.src.core.secrets.subscription_login import (
    RunnerLoginAttempt,
    SubscriptionLoginRunnerClient,
    _parse_attempt,
)
from oss.src.core.secrets.subscription_service import SubscriptionLoginService
from oss.src.core.secrets.types import (
    SubscriptionLoginAttemptNotFound,
    SubscriptionLoginRunnerNotConfigured,
    SubscriptionLoginRunnerUnavailable,
    SubscriptionSecretNotFound,
)
from oss.src.dbs.postgres.secrets.mappings import (
    map_secrets_dbe_to_dto,
    map_secrets_dto_to_dbe,
    map_secrets_dto_to_dbe_update,
)
from oss.tests.pytest.utils.organization_secrets import (
    load_effective_from_list,
    open_plain_effective,
    owner_scope,
)


PROJECT_ID = uuid4()
USER_ID = uuid4()

_HOUR_MS = 3_600_000


def _segment(payload: dict) -> str:
    return urlsafe_b64encode(json_dumps(payload).encode()).decode().rstrip("=")


def _access_token(account_id: str = "acct-1") -> str:
    """An access token shaped like Codex's: three segments, the account in the claim.

    The signature is filler. Nothing on this side of the wire verifies it, and nothing
    could: the platform is not the audience.
    """
    header = _segment({"alg": "RS256", "typ": "JWT"})
    payload = _segment(
        {"https://api.openai.com/auth": {"chatgpt_account_id": account_id}}
    )
    return f"{header}.{payload}.c2lnbmF0dXJl"


def _expires_in(hours: float) -> int:
    """An absolute expiry in epoch milliseconds, the unit Pi writes."""
    return int(datetime.now(timezone.utc).timestamp() * 1000) + int(hours * _HOUR_MS)


LOGIN = {
    "type": "oauth",
    "access": _access_token(),
    "refresh": "refresh-1",
    "expires": _expires_in(1),
    "accountId": "acct-1",
}


def _later(minutes: int = 10) -> str:
    return (datetime.now(timezone.utc) + timedelta(minutes=minutes)).isoformat()


class _FakeSecretsDAO:
    """Stores rows the way the postgres DAO does: mapped, encrypted-shaped, JSON."""

    load_effective = load_effective_from_list
    open_effective = open_plain_effective

    def __init__(self):
        self.rows: dict = {}
        # Counts the updates that actually reached the row, so a test can prove a poll
        # wrote nothing.
        self.writes = 0

    async def create(
        self,
        *,
        owner,
        create_secret_dto,
        management=None,
        **_kwargs,
    ):
        project_id, organization_id = owner_scope(owner)
        dbe = map_secrets_dto_to_dbe(
            project_id=project_id,
            organization_id=organization_id,
            secret_dto=create_secret_dto,
        )
        dbe.id = uuid4()
        self.rows[str(dbe.id)] = dbe
        return map_secrets_dbe_to_dto(secrets_dbe=dbe)

    async def list(
        self,
        *,
        owner,
        **_kwargs,
    ):
        project_id, organization_id = owner_scope(owner)
        return [map_secrets_dbe_to_dto(secrets_dbe=dbe) for dbe in self.rows.values()]

    async def get_by_id(
        self,
        *,
        owner,
        secret_id,
        **_kwargs,
    ):
        project_id, organization_id = owner_scope(owner)
        dbe = self.rows.get(str(secret_id))
        return map_secrets_dbe_to_dto(secrets_dbe=dbe) if dbe else None

    async def get_by_slug(
        self,
        *,
        owner,
        secret_slug,
        **_kwargs,
    ):
        project_id, organization_id = owner_scope(owner)
        for dbe in self.rows.values():
            if dbe.slug == secret_slug:
                return map_secrets_dbe_to_dto(secrets_dbe=dbe)
        return None

    async def update(
        self,
        *,
        owner,
        secret_id,
        update_secret_dto,
        user_id=None,
        resolve_update=None,
        **_kwargs,
    ):
        project_id, organization_id = owner_scope(owner)
        dbe = self.rows.get(str(secret_id))
        if dbe is None:
            return None

        # Production resolves against the locked row at exactly this point.
        if resolve_update is not None:
            resolved = resolve_update(
                map_secrets_dbe_to_dto(secrets_dbe=dbe),
                update_secret_dto,
            )
            # None means nothing to change: production returns before it maps or commits.
            if resolved is None:
                return map_secrets_dbe_to_dto(secrets_dbe=dbe)
            update_secret_dto = resolved

        self.writes += 1
        map_secrets_dto_to_dbe_update(
            secrets_dbe=dbe,
            update_secret_dto=update_secret_dto,
            user_id=user_id,
        )
        return map_secrets_dbe_to_dto(secrets_dbe=dbe)

    async def delete(
        self,
        *,
        owner,
        secret_id,
        authorize_delete=None,
        **_kwargs,
    ):
        project_id, organization_id = owner_scope(owner)
        self.rows.pop(str(secret_id), None)


class _FakeRunner:
    """Answers the runner routes from a script the test sets, and records every call."""

    def __init__(self, *, configured: bool = True):
        self.configured = configured
        self.next_attempt: Optional[RunnerLoginAttempt] = None
        # One entry per start, taken in order, for the tests that start twice at once.
        self.starts: list = []
        self.raises: Optional[Exception] = None
        self.deleted: list = []
        # The address each DELETE went to, in the order of `deleted`. None is the Service URL.
        self.deleted_at: list = []
        # The replica id each DELETE was told to expect at that address.
        self.deleted_replica_ids: list = []
        self.started_with: list = []
        self.started = 0
        # Set it to hold both starts inside the runner call, so two tabs reach the row
        # with an attempt each.
        self.start_gate: Optional[asyncio.Event] = None

    @property
    def calls(self) -> int:
        return self.started + len(self.deleted)

    async def start_attempt(
        self, *, provider, project_id, secret_id, organization_id=None
    ):
        self.started += 1
        started = {
            "provider": provider,
            "project_id": project_id,
            "secret_id": secret_id,
        }
        if organization_id is not None:
            started["organization_id"] = organization_id
        self.started_with.append(started)
        if self.raises is not None:
            raise self.raises
        answer = self.starts.pop(0) if self.starts else None
        if self.start_gate is not None:
            await self.start_gate.wait()
        return answer or self.next_attempt

    async def delete_attempt(
        self, *, attempt_id, base_url=None, runner_replica_id=None
    ):
        self.deleted.append(attempt_id)
        self.deleted_at.append(base_url)
        self.deleted_replica_ids.append(runner_replica_id)
        return True


@pytest.fixture(name="vault")
def _vault():
    return VaultService(_FakeSecretsDAO())


@pytest.fixture(name="runner")
def _runner():
    return _FakeRunner()


@pytest.fixture(name="service")
def _service(vault, runner):
    return SubscriptionLoginService(
        vault_service=vault,
        runner_client=runner,
        claude_token_client=ClaudeTokenClient(),
    )


async def _make_secret(vault: VaultService, data: dict | None = None):
    secret = await vault.create_secret(
        project_id=PROJECT_ID,
        create_secret_dto=CreateSecretDTO.model_validate(
            {
                "header": {"name": "ChatGPT"},
                "secret": {"kind": "subscription_provider", "data": {}},
            }
        ),
    )
    return _seed(vault, secret.id, data) if data else secret


def _seed(vault: VaultService, secret_id, data: dict):
    """Put server-owned login state straight on the stored row.

    Create and update refuse these fields now, so a test that needs a signed-in connection
    writes the row itself instead of posting a state the API would reject.
    """
    dbe = vault.secrets_dao.rows[str(secret_id)]
    stored = json_loads(dbe.data)
    stored.update(data)
    dbe.data = json_dumps(stored)
    return map_secrets_dbe_to_dto(secrets_dbe=dbe)


async def _read(vault: VaultService, secret_id):
    return await vault.get_secret_by_id(secret_id=secret_id, project_id=PROJECT_ID)


async def _report(service, secret_id, attempt_id="att-1", **outcome):
    """Report an outcome the way the runner pod that ran the attempt does."""
    await service.report_attempt_outcome(
        project_id=PROJECT_ID,
        secret_id=secret_id,
        attempt_id=attempt_id,
        **outcome,
    )


async def _poll(service, secret_id, attempt_id="att-1"):
    return await service.read_attempt(
        project_id=PROJECT_ID, secret_id=secret_id, attempt_id=attempt_id
    )


class TestCreateRules:
    async def test_a_new_connection_is_named_and_slugged(self, vault):
        secret = await _make_secret(vault)

        assert secret.slug.startswith("chatgpt-")
        assert secret.header.name == "ChatGPT"
        assert secret.data.provider_slug == "chatgpt"

    async def test_a_second_chatgpt_connection_gets_its_own_slug(self, vault):
        first = await _make_secret(vault)
        second = await _make_secret(vault)

        assert first.slug != second.slug

    async def test_a_caller_cannot_choose_the_storage_slug(self, vault):
        secret = await vault.create_secret(
            project_id=PROJECT_ID,
            create_secret_dto=CreateSecretDTO.model_validate(
                {
                    "slug": "my-personal-plan",
                    "header": {"name": "Personal ChatGPT"},
                    "secret": {"kind": "subscription_provider", "data": {}},
                }
            ),
        )

        assert secret.slug.startswith("personal-chatgpt-")
        assert secret.header.name == "Personal ChatGPT"
        assert secret.data.provider_slug == "personal-chatgpt"


class TestAttemptLifecycle:
    async def test_start_stores_the_attempt_and_hides_the_code_from_the_row_reader(
        self, vault, runner, service
    ):
        secret = await _make_secret(vault)
        runner.next_attempt = RunnerLoginAttempt(
            attempt_id="att-1",
            state="pending",
            user_code="ABCD-EFGH",
            verification_uri="https://example.test/device",
            expires_at=_later(),
            poll_after_ms=5000,
            runner_address="http://10.8.2.17:8765",
        )

        view = await service.start_attempt(
            project_id=PROJECT_ID, secret_id=secret.id, user_id=USER_ID
        )

        assert view.attempt_id == "att-1"
        assert view.state == "pending"
        assert view.user_code == "ABCD-EFGH"
        assert view.poll_after_ms == 5000

        stored = await _read(vault, secret.id)
        assert stored.data.login_attempt.id == "att-1"
        assert (
            stored.data.login_attempt.verification_uri == "https://example.test/device"
        )
        assert stored.data.login_attempt.state == "pending"

    async def test_start_tells_the_runner_where_to_report_and_keeps_its_address(
        self, vault, runner, service
    ):
        secret = await _make_secret(vault)
        runner.next_attempt = RunnerLoginAttempt(
            attempt_id="att-1",
            state="pending",
            expires_at=_later(),
            runner_address="http://10.8.2.17:8765",
            runner_replica_id="agenta-runner-6f9c7d5b8-aaaaa",
        )

        await service.start_attempt(project_id=PROJECT_ID, secret_id=secret.id)

        assert runner.started_with == [
            {
                "provider": "chatgpt",
                "project_id": str(PROJECT_ID),
                "secret_id": str(secret.id),
            }
        ]
        stored = (await _read(vault, secret.id)).data.login_attempt
        assert stored.runner_address == "http://10.8.2.17:8765"
        assert stored.runner_replica_id == "agenta-runner-6f9c7d5b8-aaaaa"

    async def test_start_is_idempotent_while_an_attempt_is_live(
        self, vault, runner, service
    ):
        secret = await _make_secret(
            vault,
            {
                "login_attempt": {
                    "id": "att-live",
                    "expires_at": _later(),
                    "user_code": "LIVE-CODE",
                    "poll_after_ms": 3000,
                }
            },
        )
        runner.raises = AssertionError("the runner must not be asked for a new attempt")

        view = await service.start_attempt(project_id=PROJECT_ID, secret_id=secret.id)

        assert view.attempt_id == "att-live"
        assert view.user_code == "LIVE-CODE"

    async def test_start_replaces_an_expired_attempt(self, vault, runner, service):
        secret = await _make_secret(
            vault,
            {"login_attempt": {"id": "att-old", "expires_at": _later(-10)}},
        )
        runner.next_attempt = RunnerLoginAttempt(attempt_id="att-new", state="pending")

        view = await service.start_attempt(project_id=PROJECT_ID, secret_id=secret.id)

        assert view.attempt_id == "att-new"

    async def test_start_replaces_a_finished_attempt_nobody_polled(
        self, vault, runner, service
    ):
        # The browser closed before it read the outcome. The record is finished, not
        # waiting, so a new sign-in must not be handed the old one back.
        secret = await _make_secret(
            vault,
            {
                "login_attempt": {
                    "id": "att-old",
                    "expires_at": _later(),
                    "state": "failed",
                    "error": "login_failed",
                }
            },
        )
        runner.next_attempt = RunnerLoginAttempt(
            attempt_id="att-new", state="pending", expires_at=_later()
        )

        view = await service.start_attempt(project_id=PROJECT_ID, secret_id=secret.id)

        assert view.attempt_id == "att-new"
        stored = (await _read(vault, secret.id)).data.login_attempt
        assert stored.id == "att-new"
        assert stored.state == "pending"
        assert stored.error is None

    async def test_a_reported_success_stores_the_login_and_the_next_poll_answers_it(
        self, vault, runner, service
    ):
        secret = await _make_secret(
            vault,
            {"login_attempt": {"id": "att-1", "expires_at": _later()}},
        )

        await _report(service, secret.id, state="succeeded", login=LOGIN)

        stored = await _read(vault, secret.id)
        assert stored.data.login.access == LOGIN["access"]
        assert stored.data.login_version == 1
        assert stored.data.login_generation == 1
        assert stored.data.login_state == SubscriptionLoginState.READY
        # The record waits for the browser's poll; the credential is not in it.
        assert stored.data.login_attempt.state == "succeeded"
        assert LOGIN["refresh"] not in stored.data.login_attempt.model_dump_json()

        view = await _poll(service, secret.id)

        assert view.state == "succeeded"
        assert view.error is None
        assert (await _read(vault, secret.id)).data.login_attempt is None
        assert runner.calls == 0

        # The answer is read once. A second poll finds no attempt, as it did when the
        # first poll stored the login itself.
        with pytest.raises(SubscriptionLoginAttemptNotFound):
            await _poll(service, secret.id)

    async def test_a_repeated_success_report_does_not_bump_again(self, vault, service):
        secret = await _make_secret(
            vault,
            {"login_attempt": {"id": "att-1", "expires_at": _later()}},
        )

        # The runner retries a report whose answer it lost.
        await _report(service, secret.id, state="succeeded", login=LOGIN)
        await _report(service, secret.id, state="succeeded", login=LOGIN)

        stored = await _read(vault, secret.id)
        assert stored.data.login_version == 1
        assert stored.data.login_generation == 1

    async def test_the_same_login_is_not_stored_twice_for_a_live_attempt(
        self, vault, service
    ):
        # The refresh token is the second guard, behind the attempt id. It holds even on a
        # row that still carries the attempt the login came from.
        secret = await _make_secret(
            vault,
            {
                "login": LOGIN,
                "login_version": 1,
                "login_generation": 1,
                "login_state": "ready",
                "login_attempt": {"id": "att-1", "expires_at": _later()},
            },
        )

        bound = await service._finish_attempt(
            project_id=PROJECT_ID,
            secret_id=secret.id,
            attempt_id="att-1",
            state="succeeded",
            login=LOGIN,
        )

        # The row still belongs to this attempt, so the login IS installed and the poll
        # reports the success. Only a binding that moved answers otherwise.
        assert bound is True
        stored = await _read(vault, secret.id)
        assert stored.data.login_version == 1
        assert stored.data.login_generation == 1
        assert stored.data.login_attempt.id == "att-1"
        assert stored.data.login_attempt.state == "succeeded"

    async def test_a_failed_attempt_reports_its_reason_without_touching_the_row(
        self, vault, runner, service
    ):
        """The attempt's error belongs to the attempt, not to the stored login.

        `login_error` says why the login a run held stopped working. A sign-in the user did
        not finish says nothing about that, so it must not overwrite it.
        """
        secret = await _make_secret(
            vault,
            {
                "login_attempt": {"id": "att-1", "expires_at": _later()},
                "login_state": "needs_login",
                "login_error": "refresh_rejected",
            },
        )

        await _report(service, secret.id, state="failed", error="access_denied")
        view = await _poll(service, secret.id)

        assert view.state == "failed"
        assert view.error == "access_denied"
        stored = await _read(vault, secret.id)
        assert stored.data.login_attempt is None
        assert stored.data.login_error == "refresh_rejected"
        assert runner.calls == 0

    async def test_a_reported_expiry_polls_as_expired(self, vault, service):
        secret = await _make_secret(
            vault,
            {"login_attempt": {"id": "att-1", "expires_at": _later()}},
        )

        await _report(service, secret.id, state="expired", error="timed_out")
        view = await _poll(service, secret.id)

        assert view.state == "expired"
        assert view.error == "timed_out"
        assert (await _read(vault, secret.id)).data.login_attempt is None

    async def test_a_long_reported_reason_is_clipped(self, vault, service):
        secret = await _make_secret(
            vault,
            {"login_attempt": {"id": "att-1", "expires_at": _later()}},
        )

        await _report(service, secret.id, state="failed", error="x" * 1000)

        assert len((await _poll(service, secret.id)).error) == 200

    async def test_a_pending_attempt_past_its_deadline_polls_as_expired(
        self, vault, runner, service
    ):
        """The runner pod that ran the provider poll died before it reported.

        Nothing will ever report this attempt. Its deadline is the provider's own window,
        so once it has passed the attempt cannot succeed any more.
        """
        secret = await _make_secret(
            vault,
            {"login_attempt": {"id": "att-1", "expires_at": _later(-5)}},
        )

        view = await _poll(service, secret.id)

        assert view.state == "expired"
        assert view.error == "timed_out"
        assert (await _read(vault, secret.id)).data.login_attempt is None
        assert runner.calls == 0

    async def test_a_pending_attempt_just_past_its_deadline_still_waits_for_a_report(
        self, vault, service
    ):
        # The runner reports the provider's last answer at about the deadline. A success
        # that lands a moment late must still find its record.
        just_past = (datetime.now(timezone.utc) - timedelta(seconds=5)).isoformat()
        secret = await _make_secret(
            vault,
            {"login_attempt": {"id": "att-1", "expires_at": just_past}},
        )

        assert (await _poll(service, secret.id)).state == "pending"

        await _report(service, secret.id, state="succeeded", login=LOGIN)

        assert (await _poll(service, secret.id)).state == "succeeded"

    async def test_polling_another_connections_attempt_id_is_refused(
        self, vault, runner, service
    ):
        secret = await _make_secret(
            vault,
            {"login_attempt": {"id": "att-mine", "expires_at": _later()}},
        )

        with pytest.raises(SubscriptionLoginAttemptNotFound):
            await _poll(service, secret.id, "att-theirs")

        assert runner.calls == 0

    async def test_a_pending_poll_does_not_rewrite_an_unchanged_attempt(
        self, vault, runner, service
    ):
        secret = await _make_secret(
            vault,
            {
                "login_attempt": {
                    "id": "att-1",
                    "expires_at": _later(),
                    "user_code": "ABCD",
                    "verification_uri": "https://example.test/device",
                    "poll_after_ms": 5000,
                }
            },
        )
        before = (await _read(vault, secret.id)).data.model_dump(mode="json")

        view = await _poll(service, secret.id)

        assert view.state == "pending"
        assert (await _read(vault, secret.id)).data.model_dump(mode="json") == before
        assert runner.calls == 0

    async def test_cancel_clears_the_attempt_and_stops_it_on_its_own_pod(
        self, vault, runner, service
    ):
        secret = await _make_secret(
            vault,
            {
                "login_attempt": {
                    "id": "att-1",
                    "expires_at": _later(),
                    "runner_address": "http://10.8.2.17:8765",
                    "runner_replica_id": "agenta-runner-6f9c7d5b8-aaaaa",
                }
            },
        )

        view = await service.cancel_attempt(
            project_id=PROJECT_ID, secret_id=secret.id, attempt_id="att-1"
        )

        assert view.state == "cancelled"
        assert runner.deleted == ["att-1"]
        assert runner.deleted_at == ["http://10.8.2.17:8765"]
        assert runner.deleted_replica_ids == ["agenta-runner-6f9c7d5b8-aaaaa"]
        assert (await _read(vault, secret.id)).data.login_attempt is None

    async def test_cancel_without_a_recorded_address_uses_the_service_url(
        self, vault, runner, service
    ):
        secret = await _make_secret(
            vault,
            {"login_attempt": {"id": "att-1", "expires_at": _later()}},
        )

        await service.cancel_attempt(
            project_id=PROJECT_ID, secret_id=secret.id, attempt_id="att-1"
        )

        assert runner.deleted == ["att-1"]
        assert runner.deleted_at == [None]

    async def test_cancel_clears_the_record_before_it_sends_the_delete(
        self, vault, runner, service
    ):
        """A DELETE to a dead pod waits out its timeout. The record must already be gone,
        so a sign-in started again meanwhile gets a new code, and a report that lands
        meanwhile finds nothing to apply to."""
        secret = await _make_secret(
            vault,
            {"login_attempt": {"id": "att-1", "expires_at": _later()}},
        )
        seen_during_delete: list = []
        late_report: list = []
        send_delete = runner.delete_attempt

        async def delete_while_a_report_lands(**kwargs):
            seen_during_delete.append(
                (await _read(vault, secret.id)).data.login_attempt
            )
            try:
                await _report(service, secret.id, state="succeeded", login=LOGIN)
            except SubscriptionLoginAttemptNotFound as e:
                late_report.append(e)
            return await send_delete(**kwargs)

        runner.delete_attempt = delete_while_a_report_lands

        view = await service.cancel_attempt(
            project_id=PROJECT_ID, secret_id=secret.id, attempt_id="att-1"
        )

        assert view.state == "cancelled"
        assert seen_during_delete == [None]
        assert len(late_report) == 1, "the late report is refused with not-found"
        stored = (await _read(vault, secret.id)).data
        assert stored.login is None
        assert stored.login_version == 0
        assert stored.login_attempt is None

    async def test_cancel_after_a_reported_success_answers_the_success(
        self, vault, runner, service
    ):
        # The user approved the code and the runner reported it before the cancel arrived.
        # The login the user authorized stays, and the cancel says so.
        secret = await _make_secret(
            vault,
            {"login_attempt": {"id": "att-1", "expires_at": _later()}},
        )
        await _report(service, secret.id, state="succeeded", login=LOGIN)

        view = await service.cancel_attempt(
            project_id=PROJECT_ID, secret_id=secret.id, attempt_id="att-1"
        )

        assert view.state == "succeeded"
        assert view.error is None
        # The provider poll already ended, so there is nothing to stop.
        assert runner.deleted == []
        stored = (await _read(vault, secret.id)).data
        assert stored.login_state == SubscriptionLoginState.READY
        assert stored.login_attempt is None

    async def test_cancel_after_a_reported_failure_answers_the_failure(
        self, vault, runner, service
    ):
        secret = await _make_secret(
            vault,
            {"login_attempt": {"id": "att-1", "expires_at": _later()}},
        )
        await _report(service, secret.id, state="failed", error="login_failed")

        view = await service.cancel_attempt(
            project_id=PROJECT_ID, secret_id=secret.id, attempt_id="att-1"
        )

        assert view.state == "failed"
        assert view.error == "login_failed"
        assert runner.deleted == []

    async def test_a_dead_attempt_poll_does_not_clear_a_success_that_landed_meanwhile(
        self, vault, service
    ):
        """The poll read a pending record past its deadline; the runner's success report
        landed before the poll took the lock to clear it. The success must win."""
        secret = await _make_secret(
            vault,
            {"login_attempt": {"id": "att-1", "expires_at": _later(-5)}},
        )
        stale = await _read(vault, secret.id)
        await _report(service, secret.id, state="succeeded", login=LOGIN)

        load = service._load
        loads: list = []

        async def stale_first(**kwargs):
            loads.append(kwargs)
            return stale if len(loads) == 1 else await load(**kwargs)

        service._load = stale_first

        view = await _poll(service, secret.id)

        assert view.state == "succeeded"
        stored = (await _read(vault, secret.id)).data
        assert stored.login_state == SubscriptionLoginState.READY
        assert stored.login_attempt is None

    async def test_a_missing_connection_is_not_found(self, service):
        with pytest.raises(SubscriptionSecretNotFound):
            await service.start_attempt(project_id=PROJECT_ID, secret_id=uuid4())

    async def test_an_unconfigured_runner_surfaces_as_its_own_failure(
        self, vault, runner, service
    ):
        secret = await _make_secret(vault)
        runner.raises = SubscriptionLoginRunnerNotConfigured()

        with pytest.raises(SubscriptionLoginRunnerNotConfigured):
            await service.start_attempt(project_id=PROJECT_ID, secret_id=secret.id)

    async def test_a_dead_runner_surfaces_as_unavailable(self, vault, runner, service):
        secret = await _make_secret(vault)
        runner.raises = SubscriptionLoginRunnerUnavailable()

        with pytest.raises(SubscriptionLoginRunnerUnavailable):
            await service.start_attempt(project_id=PROJECT_ID, secret_id=secret.id)

    async def test_a_pending_poll_writes_nothing(self, vault, runner, service):
        """A browser polls every couple of seconds for up to fifteen minutes.

        Nothing about the attempt changes while it is pending, so a poll that learns
        nothing must not touch the row: the write would move the lifecycle columns and
        evict the project's vault cache on every tick.
        """
        secret = await _make_secret(
            vault,
            {
                "login_attempt": {
                    "id": "att-1",
                    "expires_at": _later(),
                    "user_code": "ABCD-EFGH",
                    "verification_uri": "https://example.test/device",
                    "poll_after_ms": 5000,
                }
            },
        )
        vault.secrets_dao.writes = 0

        for _ in range(3):
            view = await _poll(service, secret.id)

        assert vault.secrets_dao.writes == 0
        assert view.state == "pending"
        assert view.user_code == "ABCD-EFGH"
        assert view.verification_uri == "https://example.test/device"
        assert view.poll_after_ms == 5000


class TestTwoTabsStartAtOnce:
    """Both tabs reach the runner. Only one code can be redeemed, so both are shown it.

    The row binds one attempt at a time. Before the recheck under the lock, the second
    start overwrote the binding and left the first browser showing a code that could
    never complete.
    """

    async def test_the_second_start_keeps_the_bound_attempt_and_cancels_its_own(
        self, vault, runner, service
    ):
        secret = await _make_secret(vault)
        runner.start_gate = asyncio.Event()
        runner.starts = [
            RunnerLoginAttempt(
                attempt_id="att-first",
                state="pending",
                user_code="FIRST-CODE",
                expires_at=_later(),
                runner_address="http://pod-first:8765",
                runner_replica_id="pod-first",
            ),
            RunnerLoginAttempt(
                attempt_id="att-second",
                state="pending",
                user_code="SECOND-CODE",
                expires_at=_later(),
                runner_address="http://pod-second:8765",
                runner_replica_id="pod-second",
            ),
        ]

        first = asyncio.create_task(
            service.start_attempt(project_id=PROJECT_ID, secret_id=secret.id)
        )
        second = asyncio.create_task(
            service.start_attempt(project_id=PROJECT_ID, secret_id=secret.id)
        )
        for _ in range(100):
            if runner.started == 2:
                break
            await asyncio.sleep(0)
        assert runner.started == 2, "both starts must reach the runner"
        runner.start_gate.set()

        views = [await first, await second]

        # Both callers hold the one attempt the row is bound to.
        assert views[0].attempt_id == views[1].attempt_id
        assert views[0].user_code == views[1].user_code
        stored = await _read(vault, secret.id)
        assert stored.data.login_attempt.id == views[0].attempt_id

        # The redundant attempt is cancelled on the runner rather than left to expire.
        loser = "att-second" if views[0].attempt_id == "att-first" else "att-first"
        assert runner.deleted == [loser]
        # On the pod that runs the redundant attempt, not whichever pod the Service URL picks.
        assert runner.deleted_at == [
            "http://pod-second:8765"
            if loser == "att-second"
            else "http://pod-first:8765"
        ]
        assert runner.deleted_replica_ids == [
            "pod-second" if loser == "att-second" else "pod-first"
        ]


class TestTheRunsReasonSurvivesAnAttempt:
    """`login_error` says why the STORED login died. Only a run writes it.

    The card turns it into a sentence: `refresh_rejected` reads "no longer valid", anything
    else reads "needs to be renewed". A sign-in the user starts and abandons must not change
    that sentence, because it answers a different question.
    """

    async def _dead_login(self, vault):
        return await _make_secret(
            vault,
            {
                "login": LOGIN,
                "login_version": 2,
                "login_generation": 1,
                "login_state": "needs_login",
                "login_error": "refresh_rejected",
            },
        )

    async def test_a_cancelled_attempt_leaves_the_runs_reason_in_place(
        self, vault, runner, service
    ):
        secret = await self._dead_login(vault)
        runner.next_attempt = RunnerLoginAttempt(
            attempt_id="att-1",
            state="pending",
            user_code="ABCD-EFGH",
            expires_at=_later(),
        )

        started = await service.start_attempt(
            project_id=PROJECT_ID, secret_id=secret.id, user_id=USER_ID
        )
        # Starting the sign-in does not answer why the old login died either.
        assert (await _read(vault, secret.id)).data.login_error == "refresh_rejected"

        await service.cancel_attempt(
            project_id=PROJECT_ID,
            secret_id=secret.id,
            attempt_id=started.attempt_id,
            user_id=USER_ID,
        )

        stored = (await _read(vault, secret.id)).data
        assert stored.login_attempt is None
        assert stored.login_state == SubscriptionLoginState.NEEDS_LOGIN
        assert stored.login_error == "refresh_rejected"

    async def test_the_sign_in_that_lands_is_what_clears_it(
        self, vault, runner, service
    ):
        secret = await self._dead_login(vault)
        runner.next_attempt = RunnerLoginAttempt(
            attempt_id="att-1", state="pending", expires_at=_later()
        )
        started = await service.start_attempt(
            project_id=PROJECT_ID, secret_id=secret.id, user_id=USER_ID
        )

        await _report(
            service,
            secret.id,
            started.attempt_id,
            state="succeeded",
            login={**LOGIN, "refresh": "refresh-2"},
        )
        await _poll(service, secret.id, started.attempt_id)

        stored = (await _read(vault, secret.id)).data
        assert stored.login_state == SubscriptionLoginState.READY
        assert stored.login_error is None


class TestAReportThatOutlivesItsAttempt:
    """The user cancels and starts another login while the old attempt's pod reports.

    The DELETE may not reach the pod that runs the old provider poll, so its report can
    arrive after the row already carries the replacement. It must change nothing: not the
    stored login, not the new attempt, not the stored error.
    """

    async def _cancel_then_restart(self, vault, runner, service, secret):
        await service.cancel_attempt(
            project_id=PROJECT_ID, secret_id=secret.id, attempt_id="att-1"
        )
        runner.next_attempt = RunnerLoginAttempt(
            attempt_id="att-2",
            state="pending",
            user_code="NEW-CODE",
            verification_uri="https://example.test/device",
            expires_at=_later(),
            poll_after_ms=4000,
        )
        await service.start_attempt(project_id=PROJECT_ID, secret_id=secret.id)

    async def _live_attempt(self, vault):
        return await _make_secret(
            vault,
            {"login_attempt": {"id": "att-1", "expires_at": _later()}},
        )

    async def test_a_late_success_does_not_install_the_cancelled_login(
        self, vault, runner, service
    ):
        secret = await self._live_attempt(vault)
        await self._cancel_then_restart(vault, runner, service, secret)

        # The route answers 404, and the runner stops retrying.
        with pytest.raises(SubscriptionLoginAttemptNotFound):
            await _report(service, secret.id, state="succeeded", login=LOGIN)

        stored = await _read(vault, secret.id)
        assert stored.data.login is None
        assert stored.data.login_version == 0
        assert stored.data.login_generation == 0
        assert stored.data.login_attempt.id == "att-2"
        assert stored.data.login_attempt.state == "pending"
        assert stored.data.login_attempt.user_code == "NEW-CODE"
        assert stored.data.login_error is None

    async def test_a_late_failure_does_not_touch_the_replacement_attempt(
        self, vault, runner, service
    ):
        secret = await self._live_attempt(vault)
        await self._cancel_then_restart(vault, runner, service, secret)

        with pytest.raises(SubscriptionLoginAttemptNotFound):
            await _report(service, secret.id, state="failed", error="access_denied")

        stored = await _read(vault, secret.id)
        assert stored.data.login_attempt.id == "att-2"
        assert stored.data.login_attempt.state == "pending"
        assert stored.data.login_attempt.error is None
        assert stored.data.login_error is None

    async def test_a_report_after_a_cancel_with_no_replacement_changes_nothing(
        self, vault, runner, service
    ):
        secret = await self._live_attempt(vault)
        await service.cancel_attempt(
            project_id=PROJECT_ID, secret_id=secret.id, attempt_id="att-1"
        )
        vault.secrets_dao.writes = 0

        with pytest.raises(SubscriptionLoginAttemptNotFound):
            await _report(service, secret.id, state="succeeded", login=LOGIN)

        assert vault.secrets_dao.writes == 0
        assert (await _read(vault, secret.id)).data.login is None


class TestPushedLogin:
    async def _ready(self, vault, **overrides):
        data = {
            "login": LOGIN,
            "login_version": 3,
            "login_generation": 1,
            "login_state": "ready",
        }
        data.update(overrides)
        return await _make_secret(vault, data)

    async def test_a_refreshed_login_is_stored_and_bumps_only_the_version(
        self, vault, service
    ):
        secret = await self._ready(vault)
        newer = {
            **LOGIN,
            "access": _access_token(),
            "refresh": "refresh-2",
            "expires": _expires_in(2),
        }

        result = await service.push_login(
            project_id=PROJECT_ID,
            secret_id=secret.id,
            login=newer,
            version=3,
            generation=1,
        )

        assert result.updated is True
        assert result.stale is False
        assert result.version == 4
        assert result.generation == 1
        assert result.login is None

        stored = await _read(vault, secret.id)
        assert stored.data.login.refresh == "refresh-2"
        assert stored.data.login_version == 4
        assert stored.data.login_generation == 1
        assert stored.data.login_state == SubscriptionLoginState.READY

    async def test_the_same_refresh_token_is_an_idempotent_no_op(self, vault, service):
        # A5: the runner returns the login on every poll until the DELETE, so the same
        # credential arrives more than once and must not bump the version twice.
        secret = await self._ready(vault)

        first = await service.push_login(
            project_id=PROJECT_ID,
            secret_id=secret.id,
            login={**LOGIN, "expires": _expires_in(5)},
            version=3,
            generation=1,
        )

        assert first.updated is False
        assert first.stale is False
        assert first.version == 3
        assert (await _read(vault, secret.id)).data.login_version == 3

    async def test_an_equal_expiry_with_a_new_refresh_token_still_wins(
        self, vault, service
    ):
        secret = await self._ready(vault)

        result = await service.push_login(
            project_id=PROJECT_ID,
            secret_id=secret.id,
            login={**LOGIN, "refresh": "refresh-2"},
            version=3,
            generation=1,
        )

        assert result.updated is True
        assert (await _read(vault, secret.id)).data.login.refresh == "refresh-2"

    async def test_an_older_expiry_never_downgrades_the_stored_login(
        self, vault, service
    ):
        secret = await self._ready(vault)

        result = await service.push_login(
            project_id=PROJECT_ID,
            secret_id=secret.id,
            login={**LOGIN, "refresh": "refresh-0", "expires": _expires_in(0.5)},
            version=3,
            generation=1,
        )

        assert result.updated is False
        assert result.stale is False
        assert (await _read(vault, secret.id)).data.login.refresh == "refresh-1"

    async def test_an_older_generation_is_stale_and_gets_the_current_login_back(
        self, vault, service
    ):
        secret = await self._ready(vault, login_generation=3)

        result = await service.push_login(
            project_id=PROJECT_ID,
            secret_id=secret.id,
            login={**LOGIN, "refresh": "refresh-old", "expires": _expires_in(9)},
            version=3,
            generation=1,
        )

        assert result.stale is True
        assert result.updated is False
        assert result.generation == 3
        assert result.login["refresh"] == "refresh-1"
        assert (await _read(vault, secret.id)).data.login.refresh == "refresh-1"

    async def test_an_unknown_newer_generation_is_refused_without_a_login(
        self, vault, service
    ):
        secret = await self._ready(vault)

        result = await service.push_login(
            project_id=PROJECT_ID,
            secret_id=secret.id,
            login={**LOGIN, "refresh": "refresh-2", "expires": _expires_in(9)},
            version=3,
            generation=9,
        )

        assert result.updated is False
        assert result.stale is False
        assert result.login is None

    async def test_a_login_for_another_account_is_refused(self, vault, service):
        secret = await self._ready(vault)
        # Self-consistent, so it clears the shape check and meets the account rule.
        other = {
            **LOGIN,
            "access": _access_token("acct-2"),
            "accountId": "acct-2",
            "refresh": "refresh-2",
            "expires": _expires_in(9),
        }

        result = await service.push_login(
            project_id=PROJECT_ID,
            secret_id=secret.id,
            login=other,
            version=3,
            generation=1,
        )

        assert result.updated is False
        assert result.reason == "other_account"
        assert (await _read(vault, secret.id)).data.login.accountId == "acct-1"

    async def test_a_push_to_a_connection_with_no_login_is_refused(
        self, vault, service
    ):
        secret = await _make_secret(vault)

        result = await service.push_login(
            project_id=PROJECT_ID,
            secret_id=secret.id,
            login={**LOGIN, "expires": _expires_in(9)},
            version=0,
            generation=0,
        )

        assert result.updated is False
        assert result.reason == "no_login"
        assert (await _read(vault, secret.id)).data.login is None

    async def test_a_real_shaped_token_for_this_account_is_accepted(
        self, vault, service
    ):
        secret = await self._ready(vault)
        refreshed = {
            **LOGIN,
            "access": _access_token("acct-1"),
            "refresh": "refresh-2",
            "expires": _expires_in(9),
        }

        result = await service.push_login(
            project_id=PROJECT_ID,
            secret_id=secret.id,
            login=refreshed,
            version=3,
            generation=1,
        )

        assert result.updated is True
        assert result.reason is None
        assert (await _read(vault, secret.id)).data.login.refresh == "refresh-2"

    async def test_a_stored_error_is_cleared_when_a_refresh_lands(self, vault, service):
        secret = await self._ready(
            vault, login_state="needs_login", login_error="refresh_rejected"
        )

        await service.push_login(
            project_id=PROJECT_ID,
            secret_id=secret.id,
            login={**LOGIN, "refresh": "refresh-2", "expires": _expires_in(2)},
            version=3,
            generation=1,
        )

        stored = await _read(vault, secret.id)
        assert stored.data.login_state == SubscriptionLoginState.READY
        assert stored.data.login_error is None


class TestAnUnusablePushedLogin:
    """A run whose own refresh went wrong still pushes whatever the auth file holds.

    Seen live: garbage strings with a later expiry, which every ordering rule then ranked
    above the working stored login. The shape check runs before those rules, so none of
    these can reach the row.
    """

    async def _ready(self, vault, login=None):
        return await _make_secret(
            vault,
            {
                "login": login or LOGIN,
                "login_version": 3,
                "login_generation": 1,
                "login_state": "ready",
            },
        )

    async def _push(self, service, secret, **overrides):
        return await service.push_login(
            project_id=PROJECT_ID,
            secret_id=secret.id,
            login={
                **LOGIN,
                "refresh": "refresh-2",
                "expires": _expires_in(9),
                **overrides,
            },
            version=3,
            generation=1,
        )

    async def _assert_refused(self, vault, secret, result):
        assert result.updated is False
        assert result.stale is False
        assert result.reason == "invalid_login"
        assert result.version == 3
        assert result.generation == 1

        stored = (await _read(vault, secret.id)).data
        assert stored.login.refresh == "refresh-1"
        assert stored.login_version == 3
        assert stored.login_generation == 1
        assert stored.login_state == SubscriptionLoginState.READY

    async def test_a_garbage_access_token_is_refused(self, vault, service):
        secret = await self._ready(vault)

        result = await self._push(service, secret, access="not-a-jwt")

        await self._assert_refused(vault, secret, result)

    async def test_a_token_whose_middle_segment_is_not_json_is_refused(
        self, vault, service
    ):
        secret = await self._ready(vault)

        result = await self._push(service, secret, access="aaa.bbbb.cccc")

        await self._assert_refused(vault, secret, result)

    async def test_a_token_for_another_account_is_refused(self, vault, service):
        secret = await self._ready(vault)

        result = await self._push(service, secret, access=_access_token("acct-9"))

        await self._assert_refused(vault, secret, result)

    async def test_an_empty_refresh_token_is_refused(self, vault, service):
        secret = await self._ready(vault)

        result = await self._push(service, secret, refresh="")

        await self._assert_refused(vault, secret, result)

    async def test_an_expiry_already_in_the_past_is_refused(self, vault, service):
        secret = await self._ready(vault)

        result = await self._push(service, secret, expires=_expires_in(-1))

        await self._assert_refused(vault, secret, result)

    async def test_an_expiry_that_is_not_an_integer_is_refused(self, vault, service):
        secret = await self._ready(vault)

        result = await self._push(service, secret, expires="9999999999999")

        await self._assert_refused(vault, secret, result)

    async def test_a_token_with_no_account_claim_is_refused(self, vault, service):
        secret = await self._ready(vault)
        no_claim = f"{_segment({'alg': 'RS256'})}.{_segment({'sub': 'x'})}.c2ln"

        result = await self._push(service, secret, access=no_claim)

        await self._assert_refused(vault, secret, result)

    async def test_a_login_without_an_account_id_field_is_stored_on_its_claim(
        self, vault, service
    ):
        """`accountId` is optional, so the claim is what both sides compare.

        The runner's own gate accepts a login that omits the field, and the two must agree.
        Reading the field instead made every such refresh look like another account's, so a
        harness that stopped writing it could never refresh a connection again.
        """
        secret = await self._ready(vault)
        login = {**LOGIN, "refresh": "refresh-2", "expires": _expires_in(9)}
        login.pop("accountId")

        result = await service.push_login(
            project_id=PROJECT_ID,
            secret_id=secret.id,
            login=login,
            version=3,
            generation=1,
        )

        assert result.updated is True
        assert result.reason is None
        assert (await _read(vault, secret.id)).data.login.refresh == "refresh-2"

    async def test_a_stored_login_without_the_field_still_refuses_another_account(
        self, vault, service
    ):
        """The guard holds from the other side too: the stored claim names the account."""
        stored = {k: v for k, v in LOGIN.items() if k != "accountId"}
        secret = await self._ready(vault, login=stored)
        other = {
            **LOGIN,
            "access": _access_token("acct-2"),
            "accountId": "acct-2",
            "refresh": "refresh-2",
            "expires": _expires_in(9),
        }

        result = await service.push_login(
            project_id=PROJECT_ID,
            secret_id=secret.id,
            login=other,
            version=3,
            generation=1,
        )

        assert result.updated is False
        assert result.reason == "other_account"


class TestAnUnusableDeviceLogin:
    async def test_a_device_login_that_hands_back_garbage_fails_the_attempt(
        self, vault, runner, service
    ):
        secret = await _make_secret(
            vault, {"login_attempt": {"id": "att-1", "expires_at": _later()}}
        )

        await _report(
            service,
            secret.id,
            state="succeeded",
            login={**LOGIN, "access": "not-a-jwt"},
        )

        stored = (await _read(vault, secret.id)).data
        assert stored.login is None
        assert stored.login_version == 0
        assert stored.login_generation == 0
        # The refusal is the attempt's, so it is reported on the attempt and nowhere else.
        assert stored.login_error is None

        view = await _poll(service, secret.id)

        assert view.state == "failed"
        assert view.error == "invalid_login"
        assert (await _read(vault, secret.id)).data.login_attempt is None

    async def test_a_success_without_a_login_fails_the_attempt(self, vault, service):
        secret = await _make_secret(
            vault, {"login_attempt": {"id": "att-1", "expires_at": _later()}}
        )

        await _report(service, secret.id, state="succeeded")

        view = await _poll(service, secret.id)
        assert view.state == "failed"
        assert view.error == "invalid_login"
        assert (await _read(vault, secret.id)).data.login is None


class TestAConnectionRemovedMidWrite:
    """The row is deleted between the load and the locked write.

    Reachable: a user disconnects the connection while a run is pushing, or while a device
    login poll is in flight. The write finds nothing to lock, so the callback that fills in
    every caller's answer never runs. Each caller must say the connection is gone rather
    than answer from an empty result.
    """

    async def _vanishing(self, vault, data: dict):
        """A row that deletes itself the moment the atomic update takes the lock."""
        secret = await _make_secret(vault, data)
        original = vault.secrets_dao.update

        async def delete_then_update(*args, **kwargs):
            vault.secrets_dao.rows.pop(str(secret.id), None)
            return await original(*args, **kwargs)

        vault.secrets_dao.update = delete_then_update
        return secret

    async def test_a_push_answers_not_found_instead_of_an_empty_result(
        self, vault, service
    ):
        secret = await self._vanishing(
            vault,
            {"login": LOGIN, "login_version": 3, "login_generation": 1},
        )

        with pytest.raises(SubscriptionSecretNotFound):
            await service.push_login(
                project_id=PROJECT_ID,
                secret_id=secret.id,
                login={**LOGIN, "refresh": "refresh-2", "expires": _expires_in(9)},
                version=3,
                generation=1,
            )

    async def test_a_failure_report_answers_not_found(self, vault, service):
        secret = await self._vanishing(
            vault,
            {"login": LOGIN, "login_version": 3, "login_generation": 1},
        )

        with pytest.raises(SubscriptionSecretNotFound):
            await service.report_login_failure(
                project_id=PROJECT_ID,
                secret_id=secret.id,
                version=3,
                generation=1,
                reason="refresh_rejected",
            )

    async def test_a_device_login_is_not_reported_as_stored(
        self, vault, runner, service
    ):
        """The worst of the three: the browser would show a sign-in that never landed."""
        secret = await self._vanishing(
            vault,
            {"login_attempt": {"id": "att-1", "expires_at": _later()}},
        )

        with pytest.raises(SubscriptionSecretNotFound):
            await _report(service, secret.id, state="succeeded", login=LOGIN)


class TestReportedFailure:
    async def test_a_failure_on_the_current_lineage_marks_the_login_dead(
        self, vault, service
    ):
        secret = await _make_secret(
            vault,
            {
                "login": LOGIN,
                "login_version": 3,
                "login_generation": 1,
                "login_state": "ready",
            },
        )

        result = await service.report_login_failure(
            project_id=PROJECT_ID,
            secret_id=secret.id,
            version=3,
            generation=1,
            reason="refresh_rejected",
        )

        assert result.stale is False
        assert result.version == 3
        assert result.generation == 1
        assert result.login is None

        stored = await _read(vault, secret.id)
        assert stored.data.login_state == SubscriptionLoginState.NEEDS_LOGIN
        assert stored.data.login_error == "refresh_rejected"

    async def test_a_newer_stored_version_is_stale_and_returns_the_login(
        self, vault, service
    ):
        secret = await _make_secret(
            vault,
            {
                "login": LOGIN,
                "login_version": 5,
                "login_generation": 1,
                "login_state": "ready",
            },
        )

        result = await service.report_login_failure(
            project_id=PROJECT_ID,
            secret_id=secret.id,
            version=3,
            generation=1,
            reason="refresh_rejected",
        )

        assert result.stale is True
        assert result.version == 5
        assert result.generation == 1
        assert result.login["refresh"] == "refresh-1"

        stored = await _read(vault, secret.id)
        assert stored.data.login_state == SubscriptionLoginState.READY
        assert stored.data.login_error is None

    async def test_a_newer_stored_generation_is_stale(self, vault, service):
        secret = await _make_secret(
            vault,
            {
                "login": LOGIN,
                "login_version": 1,
                "login_generation": 4,
                "login_state": "ready",
            },
        )

        result = await service.report_login_failure(
            project_id=PROJECT_ID,
            secret_id=secret.id,
            version=1,
            generation=2,
            reason="refresh_rejected",
        )

        assert result.stale is True
        assert result.generation == 4
        assert result.login is not None
        assert (
            await _read(vault, secret.id)
        ).data.login_state == SubscriptionLoginState.READY

    async def test_a_long_reason_is_clipped(self, vault, service):
        secret = await _make_secret(vault, {"login": LOGIN, "login_version": 1})

        await service.report_login_failure(
            project_id=PROJECT_ID,
            secret_id=secret.id,
            version=1,
            generation=0,
            reason="x" * 500,
        )

        assert len((await _read(vault, secret.id)).data.login_error) == 200


class _FakeRunnerHttp:
    """Stands in for `httpx.AsyncClient` under the runner client: answers `/health` and the
    DELETE, and records each client's timeout, each call, and each call's own timeout."""

    def __init__(self, *, health_replica_id="pod-a", health_error=None):
        self.health_replica_id = health_replica_id
        self.health_error = health_error
        self.timeouts: list = []
        self.get_timeouts: list = []
        self.delete_timeouts: list = []
        self.gets: list = []
        self.deletes: list = []

    def client(self, *args, timeout=None, **kwargs):
        self.timeouts.append(timeout)
        return self

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False

    async def get(self, url, headers=None, timeout=None):
        self.gets.append({"url": url, "headers": headers})
        self.get_timeouts.append(timeout)
        if self.health_error is not None:
            raise self.health_error
        return httpx.Response(
            200, json={"status": "ok", "replicaId": self.health_replica_id}
        )

    async def delete(self, url, headers=None, timeout=None):
        self.deletes.append(url)
        self.delete_timeouts.append(timeout)
        return httpx.Response(204)


_POD_ADDRESS = "http://10.8.2.17:8765"
_SERVICE_URL = "http://agenta-runner:8765"


class TestTheCancelChecksThePodBeforeItTrustsTheAddress:
    """Kubernetes can give a dead runner pod's IP to another pod. The DELETE carries the
    runner token, so it goes to the recorded address only when the pod there answers
    `/health` with the replica id the start answer named. Otherwise the Service URL."""

    async def _delete(self, http, runner_replica_id="pod-a", base_url=_POD_ADDRESS):
        client = SubscriptionLoginRunnerClient(base_url=_SERVICE_URL, token="secret")
        with patch(
            "oss.src.core.sessions.streams.runner_client.httpx.AsyncClient",
            new=http.client,
        ):
            return await client.delete_attempt(
                attempt_id="att-1",
                base_url=base_url,
                runner_replica_id=runner_replica_id,
            )

    def test_the_start_answer_names_the_pods_replica_id(self):
        attempt = _parse_attempt(
            {
                "attemptId": "att-1",
                "replicaAddress": _POD_ADDRESS,
                "replicaId": "pod-a",
            },
            fallback_attempt_id="",
        )

        assert attempt.runner_address == _POD_ADDRESS
        assert attempt.runner_replica_id == "pod-a"

    async def test_the_same_replica_gets_the_delete_with_a_two_second_connect(self):
        http = _FakeRunnerHttp()

        assert await self._delete(http) is True

        assert http.gets == [{"url": f"{_POD_ADDRESS}/health", "headers": None}], (
            "the identity check carries no runner token"
        )
        assert http.deletes == [f"{_POD_ADDRESS}/subscription-login/attempts/att-1"]
        assert len(http.timeouts) == 1, "the check and the DELETE share one client"
        assert http.get_timeouts == [2.0]
        assert http.delete_timeouts[0].connect == 2.0

    @pytest.mark.parametrize(
        "http,runner_replica_id",
        [
            (_FakeRunnerHttp(health_replica_id="some-other-pod"), "pod-a"),
            (_FakeRunnerHttp(health_replica_id=None), "pod-a"),
            (_FakeRunnerHttp(health_error=httpx.ConnectError("refused")), "pod-a"),
            (_FakeRunnerHttp(health_error=httpx.ConnectTimeout("timed out")), "pod-a"),
            (_FakeRunnerHttp(), None),
        ],
        ids=[
            "another-replica",
            "not-a-runner",
            "health-error",
            "health-timeout",
            "no-replica-id",
        ],
    )
    async def test_any_other_answer_sends_the_delete_to_the_service_url(
        self, http, runner_replica_id
    ):
        await self._delete(http, runner_replica_id=runner_replica_id)

        assert http.deletes == [f"{_SERVICE_URL}/subscription-login/attempts/att-1"]
        assert http.delete_timeouts[-1].connect == 5.0

    async def test_no_recorded_address_uses_the_service_url_with_no_check(self):
        http = _FakeRunnerHttp()

        await self._delete(http, runner_replica_id=None, base_url=None)

        assert http.gets == []
        assert http.deletes == [f"{_SERVICE_URL}/subscription-login/attempts/att-1"]
