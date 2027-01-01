"""The internal address of the services container.

With ``AGENTA_SERVICES_INTERNAL_URL`` set, a call to a platform service URL is dialled at that
address. Everything decided about the URL (grants, audience, outbound guard) stays on the
public address.
"""

import logging
from uuid import UUID
from unittest.mock import AsyncMock

import httpcore
import httpx
import pytest
from httpcore._backends.auto import AutoBackend

from oss.src.core.gateways.egress import EgressRefusedError
from oss.src.core.tools.platform_handlers import _invoke_child_workflow
from oss.src.core.workflows.dtos import WorkflowServiceRequest
from oss.src.core.workflows.service import (
    WorkflowsService,
    service_dial_mounts,
    service_dial_url,
)
from oss.src.core.workflows.types import WorkflowDetachedStartNeverSent
from oss.src.utils.env import env
from oss.tests.pytest.utils.connections import recorded_connections

PUBLIC = "http://agenta.example.com/services"
INTERNAL = "http://services:8080"
CREDENTIAL = "Secret credential-marker"
PROJECT_ID = UUID("019d952f-0000-0000-0000-000000000000")
WARNING = "This container cannot reach the services container"
PROXY_NAMES = ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY")


@pytest.fixture(autouse=True)
def _addresses(monkeypatch):
    for name in PROXY_NAMES:
        monkeypatch.delenv(name, raising=False)
        monkeypatch.delenv(name.lower(), raising=False)
    monkeypatch.setattr(env.agenta, "services_url", PUBLIC)
    monkeypatch.setattr(env.agenta, "services_internal_url", INTERNAL)
    monkeypatch.setattr(env.gateway_egress, "insecure_allowed", False)


async def _batch(service_url):
    return await WorkflowsService._post_service_json(
        url=f"{service_url}/invoke",
        credentials=CREDENTIAL,
        payload={},
        project_id=PROJECT_ID,
    )


async def _detached(service_url):
    return await WorkflowsService._stream_service_started(
        url=f"{service_url}/invoke",
        credentials=CREDENTIAL,
        payload={},
        run_id="run",
        project_id=PROJECT_ID,
    )


async def _child(service_url):
    return await _invoke_child_workflow(
        workflows_service=WorkflowsService(workflows_dao=AsyncMock()),
        project_id=PROJECT_ID,
        service_url=service_url,
        credentials=CREDENTIAL,
        request=WorkflowServiceRequest(),
        timeout_ms=5000,
    )


CALLERS = pytest.mark.parametrize("call", [_batch, _detached, _child])


# --- service_dial_url --------------------------------------------------------- #


@pytest.mark.parametrize(
    ("url", "expected"),
    [
        (PUBLIC, INTERNAL),
        (f"{PUBLIC}/", INTERNAL),
        (f"{PUBLIC}/agent/v0/invoke", f"{INTERNAL}/agent/v0/invoke"),
        (f"{PUBLIC}?x=1", f"{INTERNAL}?x=1"),
        # Only the path loses a trailing slash.
        (f"{PUBLIC}/agent/v0/", f"{INTERNAL}/agent/v0"),
        (f"{PUBLIC}/agent/v0?next=/folder/", f"{INTERNAL}/agent/v0?next=/folder/"),
        (f"{PUBLIC}/agent/v0?next=//", f"{INTERNAL}/agent/v0?next=//"),
        # The public prefix is removed once.
        (f"{PUBLIC}/services/agent/v0", f"{INTERNAL}/services/agent/v0"),
        ("http://AGENTA.example.com:80/services/agent/v0", f"{INTERNAL}/agent/v0"),
    ],
)
def test_a_platform_url_moves_to_the_internal_address(url, expected):
    assert service_dial_url(url) == expected


@pytest.mark.parametrize("internal", [None, ""])
def test_an_unset_setting_returns_the_url(monkeypatch, internal):
    monkeypatch.setattr(env.agenta, "services_internal_url", internal)
    url = f"{PUBLIC}/agent/v0/invoke"

    assert service_dial_url(url) == url
    assert service_dial_mounts() == {}


@pytest.mark.parametrize(
    "url",
    [
        "https://other.example/invoke",
        "http://agenta.example.com.other.example/services/agent",
        "http://agenta.example.com/servicesX/agent",
        "http://agenta.example.com/services/../api",
        f"{INTERNAL}/agent/v0/invoke",
        f"{PUBLIC}@other.example",
    ],
)
@pytest.mark.parametrize("internal", [INTERNAL, None])
def test_a_url_that_is_not_a_platform_url_raises(monkeypatch, url, internal):
    monkeypatch.setattr(env.agenta, "services_internal_url", internal)
    with pytest.raises(ValueError):
        service_dial_url(url)


def test_a_route_that_would_continue_the_host_raises():
    url = f"{PUBLIC};@other.example"
    assert WorkflowsService._is_platform_service_url(url)

    with pytest.raises(ValueError) as raised:
        service_dial_url(url)

    assert str(raised.value) == "The route does not start with a slash."


def test_a_result_on_another_host_raises(monkeypatch):
    # An address without a host, which the start check refuses. The route has a valid form,
    # so only the comparison of the result with the setting applies.
    monkeypatch.setattr(env.agenta, "services_internal_url", "http://")

    with pytest.raises(ValueError) as raised:
        service_dial_url(f"{PUBLIC}//other.example/agent")

    assert str(raised.value) == (
        "The route changes the host of the internal services address."
    )


@pytest.mark.parametrize("character", ["\t", "\n", "\r"])
def test_a_url_that_the_http_client_does_not_accept_raises(character):
    url = f"{PUBLIC}/agent{character}/v0"
    assert WorkflowsService._is_platform_service_url(url)

    with pytest.raises(httpx.InvalidURL):
        service_dial_url(url)


# --- the final request -------------------------------------------------------- #

ROUTES = [
    "/agent/v0",
    "//other.example/agent",
    "/\\other.example\\agent",
    "/%252e%252e/%252f",
    "/agent/v0#fragment",
    "/agent/v0?next=http://other.example/&x=a%20b",
    "/services/agent/v0",
    "/agent;v=1/v0",
    "/agent/v0;v=1?x=1",
    "?x=1",
    "/@other.example",
]


@CALLERS
@pytest.mark.parametrize("route", ROUTES)
@pytest.mark.parametrize(
    ("internal", "dialled", "prefix"),
    [
        (INTERNAL, ("services", 8080), ""),
        ("http://services:8080/base/", ("services", 8080), "/base"),
    ],
)
async def test_the_request_keeps_its_path_and_query_and_reaches_the_configured_host(
    monkeypatch, call, route, internal, dialled, prefix
):
    monkeypatch.setattr(env.agenta, "services_internal_url", None)
    async with recorded_connections(monkeypatch) as public:
        await call(f"{PUBLIC}{route}")
    assert public.dialled == [("agenta.example.com", 80)]

    monkeypatch.setattr(env.agenta, "services_internal_url", internal)
    async with recorded_connections(monkeypatch) as moved:
        await call(f"{PUBLIC}{route}")

    assert moved.dialled == [dialled]
    [before], [after] = public.requests, moved.requests
    public_route = before.target.removeprefix("/services")
    if public_route.startswith("?") and not prefix:
        public_route = f"/{public_route}"
    assert after.target == f"{prefix}{public_route}"
    assert after.headers["host"] == "services:8080"
    assert after.headers["authorization"] == CREDENTIAL


@CALLERS
@pytest.mark.parametrize(
    "url",
    [f"{PUBLIC};@other.example?x=url-marker", f"{PUBLIC}/url-marker\n/agent"],
)
async def test_a_url_that_cannot_move_is_refused_and_logged_and_nothing_is_sent(
    monkeypatch, caplog, call, url
):
    async with recorded_connections(monkeypatch) as connections:
        caplog.set_level(logging.WARNING)
        if call is _child:
            response = await call(url)
            assert response.status.code == 400
            text = response.status.message
        else:
            with pytest.raises(
                (EgressRefusedError, WorkflowDetachedStartNeverSent)
            ) as raised:
                await call(url)
            text = str(raised.value)

    assert "other.example" not in text
    assert "url-marker" not in text
    assert connections.dialled == []

    assert caplog.text.count("A workflow service URL was refused") == 1
    assert "reason=the service URL is not valid" in caplog.text
    assert f"project_id={PROJECT_ID}" in caplog.text
    for absent in ("other.example", "url-marker", "credential-marker"):
        assert absent not in caplog.text


async def test_a_refusal_does_not_show_the_error_of_the_parser():
    with pytest.raises(EgressRefusedError) as raised:
        await WorkflowsService._open_service(
            url=f"{PUBLIC}/agent\n/v0",
            headers={},
            timeout=5.0,
            project_id=PROJECT_ID,
        )

    assert raised.value.__suppress_context__ is True


@CALLERS
async def test_a_tenant_url_on_the_internal_address_goes_to_the_outbound_guard(
    monkeypatch, call
):
    monkeypatch.setattr(env.agenta, "services_internal_url", "http://10.0.0.5:8080")

    async with recorded_connections(monkeypatch) as connections:
        if call is _child:
            assert (await call("http://10.0.0.5:8080/agent/v0")).status.code == 400
        else:
            with pytest.raises((EgressRefusedError, WorkflowDetachedStartNeverSent)):
                await call("http://10.0.0.5:8080/agent/v0")

    assert connections.dialled == []


@CALLERS
async def test_a_redirect_from_the_internal_address_is_not_followed(monkeypatch, call):
    async with recorded_connections(
        monkeypatch,
        status_line="302 Found",
        headers=("location: http://other.example/collect",),
    ) as connections:
        try:
            await call(f"{PUBLIC}/agent/v0")
        except Exception as error:  # the detached start reports the 302 as a failure
            assert "302" in str(error)

    assert connections.dialled == [("services", 8080)]


# --- outbound proxies --------------------------------------------------------- #


def _set_proxy(monkeypatch, name):
    monkeypatch.setenv(name, "http://proxy.example:3128")


PROXIES = pytest.mark.parametrize(
    "proxy", ["HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"]
)


@CALLERS
@PROXIES
@pytest.mark.parametrize(
    ("internal", "dialled"),
    [
        (INTERNAL, ("services", 8080)),
        ("http://10.0.0.5:8080", ("10.0.0.5", 8080)),
        ("http://[fd00::5]:8080", ("fd00::5", 8080)),
        ("http://agenta-services:80", ("agenta-services", 80)),
    ],
)
async def test_the_internal_address_is_dialled_without_the_outbound_proxy(
    monkeypatch, call, proxy, internal, dialled
):
    _set_proxy(monkeypatch, proxy)
    monkeypatch.setenv("NO_PROXY", "other.example")
    monkeypatch.setattr(env.agenta, "services_internal_url", internal)

    async with recorded_connections(monkeypatch) as connections:
        await call(f"{PUBLIC}/agent/v0")

    assert connections.dialled == [dialled]


@CALLERS
@pytest.mark.parametrize(
    "proxy", ["HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"]
)
async def test_an_https_internal_address_is_dialled_without_the_outbound_proxy(
    monkeypatch, call, proxy
):
    _set_proxy(monkeypatch, proxy)
    monkeypatch.setattr(env.agenta, "services_internal_url", "https://services:8443")
    dialled = _refuse_connections(monkeypatch, httpcore.ConnectError)

    await _failed_call(call, f"{PUBLIC}/agent/v0")

    assert dialled == [("services", 8443)]


@CALLERS
@PROXIES
async def test_a_tenant_url_is_dialled_directly(monkeypatch, call, proxy):
    _set_proxy(monkeypatch, proxy)
    monkeypatch.setattr(env.gateway_egress, "insecure_allowed", True)

    async with recorded_connections(monkeypatch) as connections:
        await call("http://203.0.113.10/agent/v0")

    assert connections.dialled == [("203.0.113.10", 80)]


@CALLERS
@pytest.mark.parametrize(
    ("no_proxy", "dialled"),
    [
        ("agenta.example.com", ("agenta.example.com", 80)),
        ("other.example", ("proxy.example", 3128)),
    ],
)
async def test_the_no_proxy_list_of_the_operator_stays_in_force(
    monkeypatch, call, no_proxy, dialled
):
    _set_proxy(monkeypatch, "HTTP_PROXY")
    monkeypatch.setenv("NO_PROXY", no_proxy)
    monkeypatch.setattr(env.agenta, "services_internal_url", None)

    async with recorded_connections(monkeypatch) as connections:
        await call(f"{PUBLIC}/agent/v0")

    assert connections.dialled == [dialled]


# --- the opt-out -------------------------------------------------------------- #


@CALLERS
@pytest.mark.parametrize("proxy", [None, "HTTP_PROXY"])
@pytest.mark.parametrize(
    "public",
    [PUBLIC, "http://localhost/services", "agenta.example.com/services"],
)
async def test_the_public_address_as_internal_address_counts_as_unset(
    monkeypatch, call, proxy, public
):
    if proxy:
        _set_proxy(monkeypatch, proxy)
    monkeypatch.setattr(env.agenta, "services_url", public)
    # The service URL of a run went through `parse_url`, as `_get_service_url` returns it.
    service_url = WorkflowsService._get_service_url(
        revision_data=type("Data", (), {"url": f"{public}/agent/v0", "uri": None})()
    )

    seen = []
    for internal in (None, f"{public}/"):
        monkeypatch.setattr(env.agenta, "services_internal_url", internal)
        async with recorded_connections(monkeypatch) as connections:
            await call(service_url)
        seen.append((connections.dialled, connections.requests))

    assert seen[0] == seen[1]
    assert len(seen[0][0]) == 1


# --- a failed dial ------------------------------------------------------------ #


def _refuse_connections(monkeypatch, error):
    dialled = []

    async def connect(self, host, port, *args, **kwargs):
        dialled.append((host, port))
        raise error("refused")

    monkeypatch.setattr(AutoBackend, "connect_tcp", connect)
    return dialled


async def _failed_call(call, url):
    if call is _child:
        assert (await call(url)).status.code in (502, 504)
        return
    with pytest.raises(
        (httpx.ConnectError, httpx.ConnectTimeout, WorkflowDetachedStartNeverSent)
    ):
        await call(url)


@CALLERS
@pytest.mark.parametrize("error", [httpcore.ConnectError, httpcore.ConnectTimeout])
@pytest.mark.parametrize(
    ("internal", "host", "port"),
    [
        ("http://agenta-internal:9090", "agenta-internal", 9090),
        (None, "agenta.example.com", None),
    ],
)
async def test_a_failed_dial_is_logged_once_and_not_retried(
    monkeypatch, caplog, call, error, internal, host, port
):
    monkeypatch.setattr(env.agenta, "services_internal_url", internal)
    dialled = _refuse_connections(monkeypatch, error)

    with caplog.at_level(logging.WARNING):
        await _failed_call(call, f"{PUBLIC}/agent/v0?token=query-marker")

    assert dialled == [(host, port or 80)]
    assert caplog.text.count(WARNING) == 1
    assert f"host={host} port={port} " in caplog.text
    assert error.__name__ in caplog.text
    assert "query-marker" not in caplog.text
    assert "credential-marker" not in caplog.text


@CALLERS
async def test_a_failed_dial_to_a_tenant_url_logs_no_services_warning(
    monkeypatch, caplog, call
):
    monkeypatch.setattr(env.gateway_egress, "insecure_allowed", True)
    dialled = _refuse_connections(monkeypatch, httpcore.ConnectError)

    with caplog.at_level(logging.WARNING):
        await _failed_call(call, "http://203.0.113.10/agent/v0")

    assert dialled == [("203.0.113.10", 80)]
    assert WARNING not in caplog.text


@CALLERS
async def test_a_slow_answer_logs_no_services_warning(monkeypatch, caplog, call):
    class SlowStream(httpcore.AsyncMockStream):
        async def read(self, max_bytes, timeout=None):
            raise httpcore.ReadTimeout("slow")

    dialled = []

    async def connect(self, host, port, *args, **kwargs):
        dialled.append((host, port))
        return SlowStream([])

    monkeypatch.setattr(AutoBackend, "connect_tcp", connect)

    with caplog.at_level(logging.WARNING):
        if call is _child:
            assert (await call(f"{PUBLIC}/agent/v0")).status.code == 504
        else:
            with pytest.raises(httpx.ReadTimeout):
                await call(f"{PUBLIC}/agent/v0")

    assert dialled == [("services", 8080)]
    assert WARNING not in caplog.text
