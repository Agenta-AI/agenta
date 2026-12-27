import atexit
import os
import re
import shutil
import tempfile
from pathlib import Path

import pytest

# Test modules that import entrypoints.routers at the top run the API start at
# collection, before any fixture, and a test that starts the app in a new interpreter
# reads the environment. Both need a core key. Not a real key.
_TEST_CORE_KEY = "test-only-core-key-00000000"  # gitleaks:allow
os.environ.setdefault("SUPERTOKENS_API_KEY", _TEST_CORE_KEY)


# The same import reads the two legacy alembic files. Their default paths, and the
# script_location inside them, are container paths. Point both at this checkout.
_MIGRATIONS_DIR = (
    Path(__file__).resolve().parents[4] / "ee/databases/postgres/migrations"
)
_ALEMBIC_DIR = Path(tempfile.mkdtemp(prefix="agenta-unit-alembic-"))
atexit.register(shutil.rmtree, _ALEMBIC_DIR, ignore_errors=True)
for _chain in ("core", "tracing"):
    _source = _MIGRATIONS_DIR / _chain
    _copy = _ALEMBIC_DIR / f"alembic-{_chain}.ini"
    _copy.write_text(
        re.sub(
            r"(?m)^script_location = .*$",
            f"script_location = {_source}",
            (_source / "alembic.ini").read_text(),
        )
    )
    os.environ.setdefault(f"ALEMBIC_CFG_PATH_{_chain.upper()}", str(_copy))

from oss.src.utils.env import env  # noqa: E402

if not (env.supertokens.api_key or "").strip():
    env.supertokens.api_key = _TEST_CORE_KEY
env.alembic.cfg_path_core = os.environ["ALEMBIC_CFG_PATH_CORE"]
env.alembic.cfg_path_tracing = os.environ["ALEMBIC_CFG_PATH_TRACING"]


def pytest_collection_modifyitems(config, items):
    """Auto-mark unit tests under an `events/` dir as `real_events`.

    Those tests exercise the real publish/quota machinery (patching it
    locally), so they must opt out of the autouse event-publishing stub.
    """
    events_segment = f"{os.sep}events{os.sep}"
    for item in items:
        path = str(getattr(item, "fspath", ""))
        if events_segment in path:
            item.add_marker("real_events")


@pytest.fixture(autouse=True)
def _disable_caching(monkeypatch):
    """Unit tests must not touch Redis for response caching.

    `get_cache`/`set_cache`/`invalidate_cache` all short-circuit when
    `caching.enabled` is False. With no live Redis in the unit env each cache
    op otherwise blocks ~5s on a connection timeout (e.g. a single commit does
    GET+SET+FLUSH = ~15s). Flip the flag off so the cache layer no-ops.
    """
    monkeypatch.setattr(env.agenta.api.caching, "enabled", False, raising=False)


@pytest.fixture(autouse=True)
def _supertokens_core_key(monkeypatch):
    """The API does not start without a SuperTokens core key, and tests that import
    entrypoints.routers run that start. Give them a test key; tests of the check set
    their own value."""
    monkeypatch.setattr(
        env.supertokens,
        "api_key",
        _TEST_CORE_KEY,
    )


@pytest.fixture
def supertokens_initialized():
    """For tests that send requests through the real app. Its SuperTokens middleware
    needs the SDK initialised, and another test in the same process may have reset it."""
    from supertokens_python import Supertokens

    from oss.src.core.auth.supertokens.config import init_supertokens

    try:
        Supertokens.get_instance()
    except Exception:  # pylint: disable=broad-exception-caught
        init_supertokens()


@pytest.fixture(autouse=True)
def _stub_event_publishing(request, monkeypatch):
    """Unit tests must not touch Redis/DB for event telemetry.

    Two real-I/O hops sit behind `_safe_publish`, each blocking ~5s on a
    connection timeout in the unit env:
      - `_check_l1_events_quota` (EE soft-check → Redis, then DB subscription
        fetch). An entitlements concern, not what these tests exercise.
      - `publish_event` (the Redis Stream `xadd`). Fire-and-forget telemetry.
    Stub both to the no-op/allow path. Patch `publish_event` at the source
    module and at the name already bound into events.utils.

    Tests that exercise the real publish/quota machinery opt out with
    `@pytest.mark.real_events`.
    """
    if request.node.get_closest_marker("real_events"):
        return

    async def _allow(**_kwargs):
        return True

    async def _noop_publish(**_kwargs):
        return True

    monkeypatch.setattr(
        "oss.src.core.events.utils._check_l1_events_quota",
        _allow,
        raising=False,
    )
    monkeypatch.setattr(
        "oss.src.core.events.streaming.publish_event",
        _noop_publish,
        raising=False,
    )
    monkeypatch.setattr(
        "oss.src.core.events.utils.publish_event",
        _noop_publish,
        raising=False,
    )


@pytest.fixture(autouse=True)
def _allow_resource_checks(request, monkeypatch):
    """Route tests that are not about sharing run with every agent and session
    allowed: the routes' resource checks and the embedded agent check answer
    ALLOWED, and the capability checks (`check_action_access`, which those tests
    stub) decide as before.

    Tests of the resource checks themselves opt out with
    `@pytest.mark.real_resource_checks`.
    """
    if request.node.get_closest_marker("real_resource_checks"):
        return

    from oss.src.apis.fastapi.sharing.utils import ResourceCheck  # noqa: PLC0415

    async def _allowed(*_args, **_kwargs):
        return ResourceCheck.ALLOWED

    async def _route_check(request=None, *_args, action=None, **_kwargs):
        # A session route makes ONE decision (capability and resource together, M3
        # latency fix): a test that stubs the capability check (`check_action_access`
        # in the sessions router) gets the route's answer for a missing capability.
        import oss.src.apis.fastapi.sessions.router as sessions_router  # noqa: PLC0415

        capability = getattr(sessions_router, "check_action_access", None)
        if hasattr(capability, "assert_awaited") and request is not None:
            if not await capability(
                user_uid=str(request.state.user_id),
                project_id=str(request.state.project_id),
                permission=action,
            ):
                return ResourceCheck.NO_CAPABILITY
        return ResourceCheck.ALLOWED

    monkeypatch.setattr(
        "oss.src.apis.fastapi.sharing.utils.check_resource", _route_check, raising=False
    )
    monkeypatch.setattr(
        "oss.src.apis.fastapi.sessions.router.check_resource_for",
        _allowed,
        raising=False,
    )

    async def _write_allowed(*_args, **_kwargs):
        return True

    monkeypatch.setattr(
        "oss.src.core.embeds.service.embedded_agent_visible",
        _write_allowed,
        raising=False,
    )

    monkeypatch.setattr(
        "oss.src.apis.fastapi.sessions.router.allow_session_write",
        _write_allowed,
        raising=False,
    )


@pytest.fixture(autouse=True)
def _disable_auth_total_limits(monkeypatch):
    """The sign-in tests that are not about the limits over all client IPs run
    without them: those limits count in Redis, which the unit env does not have, and
    the sign-up limits refuse when Redis does not answer. The tests of these limits
    turn them on."""
    monkeypatch.setattr(env.agenta.auth_total_limit, "enabled", False)
