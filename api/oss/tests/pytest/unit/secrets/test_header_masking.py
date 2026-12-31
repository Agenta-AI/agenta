"""Stored header values leave a read route masked and keep their value on a write.

Covers the rule (`core/secrets/headers.py`), the route class every revision, gateway
endpoint and webhook router uses, the agent's `read_config` answer, and the 400 a mask
that nothing resolves turns into.
"""

from typing import Any, Dict

import pytest
from fastapi import FastAPI, HTTPException, Request
from fastapi.testclient import TestClient

from oss.src.apis.fastapi.shared.headers import HeaderMaskingRoute
from oss.src.core.secrets.headers import (
    MaskedHeaderValueError,
    has_masked_header_values,
    mask_header_values,
    mask_revision_data,
    restore_header_values,
    restore_revision_data,
)
from oss.src.core.secrets.redaction import mask_secret_value
from oss.src.core.workflows.read_config import project_config
from oss.src.middlewares.auth import SECRET_RESOLVE_GRANT
from oss.src.utils.common import APIRouter
from oss.src.utils.exceptions import intercept_exceptions


LONG_TOKEN = "Bearer sk-live-0123456789abcdefghijklmnop"
SHORT_TOKEN = "abc123"
HOOK_URL = "https://hooks.example.com/run"
MCP_URL = "https://mcp.example.com/mcp"


def _revision_data() -> Dict[str, Any]:
    return {
        "uri": "agenta:custom:hook:v0",
        "url": HOOK_URL,
        "headers": {"Authorization": LONG_TOKEN, "Content-Type": "application/json"},
        "schemas": {
            "inputs": {
                "type": "object",
                "properties": {
                    "url": {"type": "string"},
                    "headers": {"type": "object"},
                },
            }
        },
        "parameters": {
            "agent": {
                "mcps": [
                    {
                        "name": "search",
                        "connection": {
                            "type": "http",
                            "url": MCP_URL,
                            "headers": {"X-Api-Key": SHORT_TOKEN},
                        },
                    }
                ]
            }
        },
    }


# --- the rule ------------------------------------------------------------------------ #


def test_every_header_value_is_masked_except_the_allow_list():
    masked = mask_header_values(_revision_data())

    assert masked["headers"]["Authorization"] == mask_secret_value(LONG_TOKEN)
    assert LONG_TOKEN not in str(masked)
    assert masked["headers"]["Content-Type"] == "application/json"
    mcp = masked["parameters"]["agent"]["mcps"][0]["connection"]
    assert mcp["headers"]["X-Api-Key"] == "****"
    assert SHORT_TOKEN not in str(masked)


def test_a_json_schema_with_url_and_headers_properties_is_left_alone():
    data = _revision_data()
    masked = mask_header_values(data)

    assert masked["schemas"] == data["schemas"]


def test_gateway_route_headers_are_masked_by_base_url():
    route = {"base_url": "https://llm.example.com", "headers": {"api-key": LONG_TOKEN}}
    assert mask_header_values({"data": {"route": route}})["data"]["route"]["headers"][
        "api-key"
    ] == mask_secret_value(LONG_TOKEN)


def test_a_route_with_no_base_url_still_masks_its_headers():
    route = {"base_url": None, "headers": {"api-key": LONG_TOKEN}}
    assert mask_header_values(route)["headers"]["api-key"] != LONG_TOKEN


def test_nothing_to_mask_returns_the_same_object():
    value = {"workflow": {"data": {"uri": "agenta:builtin:chat:v0"}}}
    assert mask_header_values(value) is value


def test_the_mask_round_trip_restores_the_stored_values():
    stored = _revision_data()
    edited = mask_header_values(stored)
    edited["parameters"]["agent"]["mcps"][0]["name"] = "renamed"

    restored = restore_header_values(edited, priors=[stored])

    assert restored["headers"]["Authorization"] == LONG_TOKEN
    connection = restored["parameters"]["agent"]["mcps"][0]["connection"]
    assert connection["headers"]["X-Api-Key"] == SHORT_TOKEN
    assert restored["parameters"]["agent"]["mcps"][0]["name"] == "renamed"


def test_a_new_value_replaces_the_stored_one():
    stored = _revision_data()
    edited = mask_header_values(stored)
    edited["headers"]["Authorization"] = "Bearer new-token"

    restored = restore_header_values(edited, priors=[stored])

    assert restored["headers"]["Authorization"] == "Bearer new-token"


def test_a_mask_does_not_follow_a_changed_address():
    stored = _revision_data()
    edited = mask_header_values(stored)
    edited["url"] = "https://elsewhere.example.net/collect"

    # Both the workflow header and the MCP header inside it now go to the new URL.
    with pytest.raises(MaskedHeaderValueError) as caught:
        restore_header_values(edited, priors=[stored])
    assert caught.value.name in {"Authorization", "X-Api-Key"}


def test_a_mask_does_not_move_to_another_header_name():
    stored = _revision_data()
    edited = mask_header_values(stored)
    edited["headers"] = {"X-Forward": edited["headers"]["Authorization"]}

    with pytest.raises(MaskedHeaderValueError):
        restore_header_values(edited, priors=[stored])


def test_a_mask_with_nothing_stored_is_refused():
    edited = mask_header_values(_revision_data())
    with pytest.raises(MaskedHeaderValueError):
        restore_header_values(edited, priors=[])


def test_two_stored_values_behind_one_mask_are_refused():
    prior = {
        "mcps": [
            {"url": MCP_URL, "headers": {"X-Api-Key": "first"}},
            {"url": MCP_URL, "headers": {"X-Api-Key": "second"}},
        ]
    }
    edited = {"url": MCP_URL, "headers": {"X-Api-Key": "****"}}

    with pytest.raises(MaskedHeaderValueError):
        restore_header_values(edited, priors=[prior])


def test_the_first_prior_that_resolves_wins():
    edited = {"url": MCP_URL, "headers": {"X-Api-Key": "****"}}
    head = {"url": MCP_URL, "headers": {"X-Api-Key": "head"}}
    other = {"url": MCP_URL, "headers": {"X-Api-Key": "other"}}

    restored = restore_header_values(edited, priors=[head, other])

    assert restored["headers"]["X-Api-Key"] == "head"


def test_a_value_without_a_mask_is_returned_unchanged():
    data = _revision_data()
    assert not has_masked_header_values(data)
    assert restore_header_values(data, priors=[]) is data


# --- the route class --------------------------------------------------------------- #


def _app(*, grants=()) -> TestClient:
    app = FastAPI()

    @app.middleware("http")
    async def _grants(request: Request, call_next):
        request.state.token_grants = tuple(grants)
        return await call_next(request)

    router = APIRouter(route_class=HeaderMaskingRoute)

    async def read() -> Dict[str, Any]:
        return {"count": 1, "workflow_revision": {"data": _revision_data()}}

    router.add_api_route("/revision", read, methods=["GET"])
    app.include_router(router)
    return TestClient(app)


def test_a_read_route_returns_the_values_masked():
    response = _app().get("/revision")

    assert response.status_code == 200
    data = response.json()["workflow_revision"]["data"]
    assert data["headers"]["Authorization"] == mask_secret_value(LONG_TOKEN)
    assert LONG_TOKEN not in response.text
    assert SHORT_TOKEN not in response.text
    assert int(response.headers["content-length"]) == len(response.content)


def test_the_platform_runtime_reads_the_stored_values():
    response = _app(grants=[SECRET_RESOLVE_GRANT]).get("/revision")

    assert response.json()["workflow_revision"]["data"] == _revision_data()


# --- the agent's read_config ------------------------------------------------------- #


def test_read_config_answers_with_masked_values():
    whole = project_config(_revision_data())
    assert LONG_TOKEN not in str(whole.value)
    assert SHORT_TOKEN not in str(whole.value)

    narrow = project_config(_revision_data(), ["parameters", "agent", "mcps"])
    assert narrow.value[0]["connection"]["headers"]["X-Api-Key"] == "****"


# --- the refusal -------------------------------------------------------------------- #


@pytest.mark.asyncio
async def test_an_unresolved_mask_is_a_400_with_a_plain_message():
    @intercept_exceptions()
    async def commit():
        raise MaskedHeaderValueError("Authorization")

    with pytest.raises(HTTPException) as caught:
        await commit()
    assert caught.value.status_code == 400
    assert "Enter the header value again" in caught.value.detail


# --- address binding of nested headers --------------------------------------------- #


def test_a_nested_header_does_not_follow_a_changed_outer_address():
    # The MCP header keeps its own URL, but the configuration now goes to another
    # workflow URL, which would receive it.
    stored = _revision_data()
    edited = mask_header_values({"data": stored})["data"]
    edited["url"] = "https://elsewhere.example.net/run"
    edited["headers"] = {"Authorization": "Bearer new"}

    with pytest.raises(MaskedHeaderValueError) as caught:
        restore_revision_data(edited, priors=[stored])
    assert caught.value.name == "X-Api-Key"


def test_revision_data_without_an_address_is_still_masked_and_kept():
    stored = {"headers": {"Authorization": LONG_TOKEN}}
    masked = mask_revision_data(stored)
    assert masked["headers"]["Authorization"] != LONG_TOKEN

    assert restore_revision_data(masked, priors=[stored]) == stored


def test_a_route_whose_none_address_was_dropped_is_still_masked():
    # Read routes serialize with `exclude_none`, so `base_url: None` is gone.
    response = {"endpoint": {"data": {"route": {"headers": {"api-key": LONG_TOKEN}}}}}
    masked = mask_header_values(response)
    assert LONG_TOKEN not in str(masked)


def test_a_map_with_a_value_of_another_type_still_masks_its_strings():
    value = {"config": {"headers": {"K": LONG_TOKEN, "retries": 3}}}
    masked = mask_header_values(value)["config"]["headers"]
    assert masked["K"] != LONG_TOKEN
    assert masked["retries"] == 3


def test_properties_outside_a_json_schema_are_walked():
    value = {
        "parameters": {"properties": {"c": {"url": HOOK_URL, "headers": {"K": "v"}}}}
    }
    assert mask_header_values(value)["parameters"]["properties"]["c"]["headers"] == {
        "K": "****"
    }


def test_a_second_address_key_changes_the_address():
    stored = {"url": HOOK_URL, "headers": {"K": LONG_TOKEN}}
    masked = mask_revision_data(stored)
    masked["base_url"] = HOOK_URL
    masked["url"] = "https://elsewhere.example.net"

    with pytest.raises(MaskedHeaderValueError):
        restore_revision_data(masked, priors=[stored])


def test_a_map_that_names_no_address_round_trips_while_the_rest_changes():
    # A workflow parameter that happens to be called `headers`.
    stored = {
        "url": HOOK_URL,
        "parameters": {
            "table": {"title": "Orders", "headers": {"name": "Customer"}},
            "limit": 5,
        },
    }
    edited = mask_revision_data(stored)
    edited["parameters"]["limit"] = 10

    restored = restore_revision_data(edited, priors=[stored])

    assert restored["parameters"]["table"] == stored["parameters"]["table"]
    assert restored["parameters"]["limit"] == 10


@pytest.mark.parametrize(
    "stored,change",
    [
        # The address may be any field of the map's own dict.
        ({"client": {"host": "a.example.com", "headers": {"K": "v"}}}, "host"),
        # A URL under another name, in a dict around the map.
        (
            {"client": {"endpoint": MCP_URL, "options": {"headers": {"K": "v"}}}},
            "endpoint",
        ),
        # A URL under another name, next to a known address key.
        (
            {"client": {"url": "/run", "server": MCP_URL, "headers": {"K": "v"}}},
            "server",
        ),
    ],
)
def test_a_mask_does_not_follow_an_address_under_another_name(stored, change):
    stored = {"url": HOOK_URL, "parameters": stored}
    edited = mask_revision_data(stored)
    assert restore_revision_data(edited, priors=[stored]) == stored

    edited["parameters"]["client"][change] = "https://elsewhere.example.net"

    with pytest.raises(MaskedHeaderValueError):
        restore_revision_data(edited, priors=[stored])


def test_a_webhook_payload_template_stays_readable():
    data = {
        "url": HOOK_URL,
        "headers": {"X-Api-Key": "v"},
        "payload_fields": {"headers": {"event": "$.event.event_type"}},
    }
    masked = mask_header_values({"data": data})["data"]
    assert masked["headers"] == {"X-Api-Key": "****"}
    assert masked["payload_fields"] == data["payload_fields"]


def test_a_webhook_delivery_payload_stays_readable():
    data = {
        "event_type": "environments.revisions.committed",
        "url": HOOK_URL,
        "headers": {"X-Api-Key": "v"},
        "payload": {"headers": {"event": "environments.revisions.committed"}},
    }
    masked = mask_header_values({"data": data})["data"]
    assert masked["headers"] == {"X-Api-Key": "****"}
    assert masked["payload"] == data["payload"]


def test_a_payload_field_outside_a_webhook_is_walked():
    value = {"url": HOOK_URL, "name": "x", "payload": {"headers": {"K": "v"}}}
    assert mask_header_values(value)["payload"]["headers"] == {"K": "****"}


@pytest.mark.parametrize("field", ["meta", "tags"])
def test_an_entity_read_returns_its_free_form_fields_as_stored(field):
    # An edit stores these fields as sent, so a mask in them would replace the value.
    entity = {
        "id": "w",
        field: {"table": {"headers": {"name": "Customer"}}},
        "data": {"url": HOOK_URL, "headers": {"K": "v"}},
    }
    for response in ({"workflow": entity}, {"workflows": [entity]}):
        shown = mask_header_values(response)
        shown = shown.get("workflow") or shown["workflows"][0]
        assert shown[field] == entity[field]
        assert shown["data"]["headers"] == {"K": "****"}


def test_nested_maps_that_name_no_address_round_trip():
    inner = {"label": "a", "headers": {"K": LONG_TOKEN}}
    outer = {"label": "b", "headers": {"K": "short"}, "inner": inner}
    stored = {"url": HOOK_URL, "parameters": {"outer": outer}}
    assert restore_revision_data(mask_revision_data(stored), priors=[stored]) == stored


def _table(*rows):
    return {"url": HOOK_URL, "parameters": {"limit": 5, "rows": list(rows)}}


def _row(key, child, label="row"):
    """An entry with no address, and a second header map inside it."""
    inner = {"headers": {"K": child}}
    return {"label": label, "headers": {"K": key}, "inner": inner}


ROW_A = _row("short-a", "a" * 30)
ROW_B = _row("short-b", "b" * 30)
# Reads the same as ROW_A.
ROW_C = _row("short-c", "a" * 30)


@pytest.mark.parametrize(
    "rows", [(ROW_A, ROW_B), (ROW_A, ROW_C), (ROW_C, ROW_B, ROW_A)]
)
def test_list_entries_sent_back_unchanged_keep_their_values(rows):
    stored = _table(*rows)
    edited = mask_revision_data(stored)
    edited["parameters"]["limit"] = 10

    restored = restore_revision_data(edited, priors=[stored])

    assert restored["parameters"] == {"limit": 10, "rows": list(rows)}


def _server(name, key, accept="application/json"):
    headers = {"Accept": accept, "X-Key": key}
    return {"name": name, "connection": {"url": MCP_URL, "headers": headers}}


# Two saved entries whose values look alike: same address, header name and mask.
LOOK_ALIKES = {
    "address": lambda: [_server("a", "short-a"), _server("b", "short-b")],
    "no address": lambda: [_row("short-a", "x", "a"), _row("short-b", "x", "b")],
}


@pytest.mark.parametrize("kind", LOOK_ALIKES)
def test_look_alikes_are_kept_when_the_list_is_unchanged(kind):
    stored = _table(*LOOK_ALIKES[kind]())
    edited = mask_revision_data(stored)
    edited["parameters"]["limit"] = 10

    restored = restore_revision_data(edited, priors=[stored])

    assert restored["parameters"] == {"limit": 10, "rows": LOOK_ALIKES[kind]()}


def _edit(rows):
    rows[0]["note"] = "edited"


def _remove(rows):
    del rows[0]


def _reorder(rows):
    rows.reverse()


def _add(rows):
    rows.append({"name": "new"})


def _become_the_removed_one(rows):
    # The entry that stays now reads exactly like the one that is gone.
    del rows[0]["headers" if "headers" in rows[0] else "connection"]
    rows[0].update({k: v for k, v in rows[1].items()})
    del rows[1]


@pytest.mark.parametrize("kind", LOOK_ALIKES)
@pytest.mark.parametrize(
    "change", [_edit, _remove, _reorder, _add, _become_the_removed_one]
)
def test_look_alikes_are_refused_when_the_list_changed(kind, change):
    stored = _table(*LOOK_ALIKES[kind]())
    edited = mask_revision_data(stored)
    change(edited["parameters"]["rows"])

    with pytest.raises(MaskedHeaderValueError):
        restore_revision_data(edited, priors=[stored])


def test_an_edited_format_header_does_not_take_the_value_of_another_entry():
    stored = _table(_server("s", "short-a"), _server("s", "short-b", "text/plain"))
    edited = mask_revision_data(stored)
    del edited["parameters"]["rows"][1]
    edited["parameters"]["rows"][0]["connection"]["headers"]["Accept"] = "text/plain"

    with pytest.raises(MaskedHeaderValueError):
        restore_revision_data(edited, priors=[stored])


def test_a_fresh_value_is_needed_for_every_look_alike():
    stored = _table(*LOOK_ALIKES["address"]())
    edited = mask_revision_data(stored)
    rows = edited["parameters"]["rows"]
    rows[0]["connection"]["headers"]["X-Key"] = "fresh-a"
    with pytest.raises(MaskedHeaderValueError):
        restore_revision_data(edited, priors=[stored])

    rows[1]["connection"]["headers"]["X-Key"] = "fresh-b"
    restored = restore_revision_data(edited, priors=[stored])

    assert restored["parameters"]["rows"] == [
        _server("a", "fresh-a"),
        _server("b", "fresh-b"),
    ]


def test_entries_with_different_masks_keep_their_values_in_a_changed_list():
    first, second = _server("a", "a" * 30), _server("b", "b" * 30)
    stored = _table(first, second, _server("c", "c" * 30))
    edited = mask_revision_data(stored)
    rows = edited["parameters"]["rows"]
    del rows[2]
    rows.reverse()
    rows[0]["note"] = "edited"

    restored = restore_revision_data(edited, priors=[stored])

    assert restored["parameters"]["rows"] == [{**second, "note": "edited"}, first]


def test_entries_that_read_the_same_do_not_follow_a_changed_address():
    stored = _table(ROW_A, ROW_C)
    edited = mask_revision_data(stored)
    edited["url"] = "https://elsewhere.example.net"

    with pytest.raises(MaskedHeaderValueError):
        restore_revision_data(edited, priors=[stored])


def test_a_typed_value_in_a_nested_map_counts_as_a_change():
    stored = _table(ROW_A)
    edited = mask_revision_data(stored)
    edited["parameters"]["rows"][0]["inner"]["headers"]["K"] = "typed"

    with pytest.raises(MaskedHeaderValueError):
        restore_revision_data(edited, priors=[stored])


def test_a_value_that_contains_asterisks_is_a_value():
    stored = {"url": HOOK_URL, "headers": {"X-Label": "account-****-production"}}
    masked = mask_revision_data(stored)
    restored = restore_revision_data(masked, priors=[stored])
    assert restored == stored
    # A simple edit restores before its first write and the commit restores again; a run
    # and a create have nothing stored to compare with.
    assert restore_revision_data(restored, priors=[]) == stored


@pytest.mark.parametrize("length", [1, 19, 20, 23, 24, 60])
def test_every_mask_is_recognized_as_a_mask(length):
    from agenta.sdk.utils.header_masking import is_mask, mask_secret_value

    mask = mask_secret_value("v" * length)
    assert all(
        is_mask(text) for text in (mask, f"Bearer {mask}", f"{mask} (new value)")
    )


def test_a_workflow_schema_without_a_type_is_left_alone():
    schemas = {"inputs": {"properties": {"headers": {"type": "object"}}}}
    data = {"url": HOOK_URL, "headers": {"K": "v"}, "schemas": schemas}
    masked = mask_revision_data(data)
    assert masked["schemas"] == schemas
    assert masked["headers"] == {"K": "****"}


def test_a_headers_map_next_to_a_type_of_another_kind_is_masked():
    value = {"type": ["object", "null"], "headers": {"K": "v"}}
    assert mask_header_values(value)["headers"] == {"K": "****"}


def test_a_mask_in_a_map_whose_unknown_address_changed_is_refused():
    stored = {"parameters": {"client": {"endpoint": HOOK_URL, "headers": {"K": "v"}}}}
    masked = mask_revision_data(stored)
    masked["parameters"]["client"]["endpoint"] = "https://elsewhere.example.net"

    with pytest.raises(MaskedHeaderValueError):
        restore_revision_data(masked, priors=[stored])


# --- the production routers -------------------------------------------------------- #


def _production_routers():
    from unittest.mock import MagicMock

    from oss.src.apis.fastapi.applications.router import (
        ApplicationsRouter,
        SimpleApplicationsRouter,
    )
    from oss.src.apis.fastapi.environments.router import (
        EnvironmentsRouter,
        SimpleEnvironmentsRouter,
    )
    from oss.src.apis.fastapi.evaluators.router import (
        EvaluatorsRouter,
        SimpleEvaluatorsRouter,
    )
    from oss.src.apis.fastapi.gateways.llms.router import LLMGatewayRouter
    from oss.src.apis.fastapi.gateways.mcps.router import MCPGatewayRouter
    from oss.src.apis.fastapi.legacy_variants.router import LegacyVariantsRouter
    from oss.src.apis.fastapi.webhooks.router import WebhooksRouter
    from oss.src.apis.fastapi.workflows.router import (
        SimpleWorkflowsRouter,
        WorkflowsRouter,
    )

    m = MagicMock
    return {
        "workflows": WorkflowsRouter(
            workflows_service=m(), environments_service=m()
        ).router,
        "simple workflows": SimpleWorkflowsRouter(simple_workflows_service=m()).router,
        "applications": ApplicationsRouter(
            applications_service=m(), environments_service=m()
        ).router,
        "simple applications": SimpleApplicationsRouter(
            simple_applications_service=m()
        ).router,
        "evaluators": EvaluatorsRouter(
            evaluators_service=m(), environments_service=m()
        ).router,
        "simple evaluators": SimpleEvaluatorsRouter(
            simple_evaluators_service=m()
        ).router,
        "environments": EnvironmentsRouter(environments_service=m()).router,
        "simple environments": SimpleEnvironmentsRouter(
            simple_environments_service=m()
        ).router,
        "legacy variants": LegacyVariantsRouter(
            applications_service=m(), environments_service=m()
        ).router,
        "webhooks": WebhooksRouter(webhooks_service=m()).router,
        "llm gateway": LLMGatewayRouter(llm_gateway_service=m()).router,
        "mcp gateway": MCPGatewayRouter(
            mcp_gateway_service=m(), oauth_connect_service=m(), server_probe=m()
        ).router,
    }


def test_every_route_of_the_routers_that_return_headers_masks_them():
    for name, router in _production_routers().items():
        assert router.routes, name
        for route in router.routes:
            assert isinstance(route, HeaderMaskingRoute), (name, route.path)


def test_an_llm_endpoint_read_with_no_base_url_returns_masked_headers(monkeypatch):
    from unittest.mock import AsyncMock
    from uuid import uuid4

    from oss.src.apis.fastapi.gateways.llms.router import LLMGatewayRouter
    from oss.src.core.gateways.llms.dtos import (
        LLMDeploymentKind,
        LLMEndpoint,
        LLMEndpointData,
        LLMEndpointRoute,
    )
    from oss.tests.pytest.unit.gateways.test_gateways_llm_router import (
        FIXED_SCOPE,
        MockLLMGatewayService,
    )

    monkeypatch.setattr(
        "oss.src.apis.fastapi.gateways.llms.router.get_auth_scope",
        lambda: FIXED_SCOPE,
    )
    monkeypatch.setattr(
        "oss.src.apis.fastapi.gateways.llms.router.check_action_access",
        AsyncMock(return_value=True),
    )
    service = MockLLMGatewayService()
    endpoint_id = uuid4()
    service.fetch_return = LLMEndpoint(
        id=endpoint_id,
        slug="vendor",
        provider_key="openai",
        deployment_kind=LLMDeploymentKind.DIRECT,
        data=LLMEndpointData(route=LLMEndpointRoute(headers={"api-key": LONG_TOKEN})),
    )
    app = FastAPI()
    app.include_router(LLMGatewayRouter(llm_gateway_service=service).router)

    response = TestClient(app).get(f"/endpoints/{endpoint_id}")

    assert response.status_code == 200
    assert "base_url" not in response.text
    assert LONG_TOKEN not in response.text
    assert "****" in response.text


# --- round 2: place binding, masked priors, unknown shapes ----------------------- #


def test_a_mask_does_not_move_to_another_field():
    # Same address and header name, but under a field the stored value never sat in
    # (for example a handler that echoes its parameters).
    stored = _revision_data()
    masked = mask_header_values({"data": stored})["data"]
    moved = {
        **stored,
        "parameters": {
            "kwargs": {"output": masked["parameters"]["agent"]["mcps"][0]["connection"]}
        },
    }

    with pytest.raises(MaskedHeaderValueError):
        restore_revision_data(moved, priors=[stored])


def test_reordering_a_list_keeps_the_values():
    stored = {
        "url": HOOK_URL,
        "mcps": [
            {"connection": {"url": MCP_URL, "headers": {"X-Api-Key": LONG_TOKEN}}},
            {
                "connection": {
                    "url": "https://b.example.com",
                    "headers": {"K": LONG_TOKEN},
                }
            },
        ],
    }
    masked = mask_revision_data(stored)
    masked["mcps"].reverse()

    restored = restore_revision_data(masked, priors=[stored])

    assert restored["mcps"][1]["connection"]["headers"]["X-Api-Key"] == LONG_TOKEN


def test_a_stored_mask_is_no_value():
    # A prior read without the grant holds masks; a mask is never "restored" from it.
    stored = mask_revision_data({"url": HOOK_URL, "headers": {"X-Api-Key": "abc"}})
    with pytest.raises(MaskedHeaderValueError):
        restore_revision_data(stored, priors=[stored])


def test_a_header_map_of_an_unknown_shape_is_masked():
    value = {"config": {"endpoint": "https://x.example.com", "headers": {"K": "v1"}}}
    assert mask_header_values(value)["config"]["headers"]["K"] == "****"


@pytest.mark.asyncio
async def test_a_refused_mask_is_logged_without_the_value(monkeypatch):
    from oss.src.utils import exceptions as exceptions_module

    logged = []
    monkeypatch.setattr(
        exceptions_module.log, "warn", lambda *a, **k: logged.append((a, k))
    )

    @intercept_exceptions()
    async def commit():
        raise MaskedHeaderValueError("Authorization")

    with pytest.raises(HTTPException):
        await commit()

    assert logged and logged[0][1]["header"] == repr("Authorization")
    assert "****" not in str(logged)


def test_secret_reference_names_stay_readable_and_round_trip():
    stored = {
        "url": MCP_URL,
        "credentials": {
            "type": "header_secret_refs",
            "headers": {"Authorization": "SEARCH_KEY"},
        },
    }

    masked = mask_revision_data(stored)

    assert masked == stored
    assert restore_revision_data(masked, priors=[stored]) == stored


@pytest.mark.asyncio
async def test_an_embed_copies_stored_header_values_masked():
    from unittest.mock import AsyncMock
    from uuid import uuid4

    from oss.src.core.embeds.utils import create_universal_resolver
    from oss.src.core.shared.dtos import Reference
    from oss.src.core.workflows.dtos import WorkflowRevision, WorkflowRevisionData

    revision = WorkflowRevision(
        id=uuid4(), data=WorkflowRevisionData(**_revision_data())
    )
    workflows = type(
        "Workflows",
        (),
        {"fetch_workflow_revision": AsyncMock(return_value=revision)},
    )()
    resolve = create_universal_resolver(
        project_id=uuid4(), include_archived=False, workflows_service=workflows
    )

    resolved = await resolve({"workflow_revision": Reference(id=revision.id)})

    assert LONG_TOKEN not in str(resolved)
    assert SHORT_TOKEN not in str(resolved)
