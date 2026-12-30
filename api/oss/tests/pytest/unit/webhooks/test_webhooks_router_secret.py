"""The webhook subscription routes never cache or read back a signing secret value."""

from uuid import uuid4

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

from oss.src.apis.fastapi.webhooks import router as router_module
from oss.src.apis.fastapi.webhooks.router import WebhooksRouter
from oss.src.core.access.permissions.types import Permission
from oss.src.core.webhooks.exceptions import WebhookSecretNotReadableError
from oss.src.core.webhooks.types import (
    WebhookSubscription,
    WebhookSubscriptionData,
)


PROJECT_ID = uuid4()
USER_ID = uuid4()
SECRET = "whsec_value_that_must_not_be_read_back"


class _Service:
    """Returns the signing secret on every call, so each test checks the HTTP boundary
    alone, not the service's own rule."""

    calls: list = []

    def __init__(self, subscription):
        self.subscription = subscription
        _Service.calls = []

    def _with_value(self, value=SECRET):
        _Service.calls.append(value)
        return self.subscription.model_copy(update={"secret": value})

    async def create_subscription(self, **_kwargs):
        return self._with_value()

    async def fetch_subscription(self, **_kwargs):
        return self._with_value()

    async def edit_subscription(self, *, subscription, **_kwargs):
        return self._with_value(subscription.secret or SECRET)

    async def set_subscription_active(self, **_kwargs):
        return self._with_value()

    async def query_subscriptions(self, **_kwargs):
        return [self._with_value()]

    async def delete_subscription(self, **_kwargs):
        return True

    async def test_subscription(self, **_kwargs):
        raise WebhookSecretNotReadableError(
            subscription=self.subscription, temporary=True
        )


@pytest.fixture(name="harness")
def _harness(monkeypatch):
    cache: dict = {}

    async def fake_set_cache(*, namespace, project_id, key, value, **_kwargs):
        cache[(namespace, project_id, key)] = value

    async def fake_get_cache(*, namespace, project_id, key, **_kwargs):
        return cache.get((namespace, project_id, key))

    async def fake_invalidate_cache(**_kwargs):
        return None

    async def fake_invalidate_cache_entries(entries):
        for entry in entries:
            cache.pop((entry["namespace"], entry["project_id"], entry["key"]), None)

    async def allow(**_kwargs):
        return True

    monkeypatch.setattr(router_module, "set_cache", fake_set_cache)
    monkeypatch.setattr(router_module, "get_cache", fake_get_cache)
    monkeypatch.setattr(router_module, "invalidate_cache", fake_invalidate_cache)
    monkeypatch.setattr(
        router_module, "invalidate_cache_entries", fake_invalidate_cache_entries
    )
    monkeypatch.setattr(router_module, "check_action_access", allow)

    subscription = WebhookSubscription(
        id=uuid4(),
        name="notify",
        data=WebhookSubscriptionData(url="https://example.com/hook"),
        secret_id=uuid4(),
    )
    router = WebhooksRouter(webhooks_service=_Service(subscription))

    app = FastAPI()

    @app.middleware("http")
    async def principal(request: Request, call_next):
        request.state.project_id = str(PROJECT_ID)
        request.state.user_id = str(USER_ID)
        return await call_next(request)

    app.include_router(router.router)
    return TestClient(app), cache, subscription


def test_create_returns_the_secret_once_and_does_not_cache_it(harness):
    client, cache, subscription = harness

    created = client.post(
        "/subscriptions/",
        json={
            "subscription": {
                "name": "notify",
                "data": {"url": "https://example.com/hook"},
            }
        },
    )
    fetched = client.get(f"/subscriptions/{subscription.id}")

    assert created.status_code == 200, created.text
    assert created.json()["subscription"]["secret"] == SECRET
    assert all(value.secret is None for value in cache.values())
    assert fetched.status_code == 200, fetched.text
    assert SECRET not in fetched.text


def test_the_cache_holds_no_header_value_and_a_cached_read_answers_the_same(harness):
    client, cache, subscription = harness
    subscription.data.headers = {"X-Token": "header-value"}

    first = client.get(f"/subscriptions/{subscription.id}")
    client.post(f"/subscriptions/{subscription.id}/start")
    client.put(f"/subscriptions/{subscription.id}", json=_edit_body(subscription))
    cached = client.get(f"/subscriptions/{subscription.id}")

    assert first.status_code == 200, first.text
    assert "X-Token" in first.text and "header-value" not in first.text
    assert cached.json() == first.json()
    assert cache
    assert all("header-value" not in v.model_dump_json() for v in cache.values())
    # The stored subscription keeps its values.
    assert subscription.data.headers == {"X-Token": "header-value"}


def test_a_cached_entry_with_a_secret_is_read_without_it(harness):
    client, cache, subscription = harness
    # An entry an older pod cached, with the encrypted value inside.
    cache[("webhooks", str(PROJECT_ID), f"subscription:{subscription.id}")] = (
        subscription.model_copy(update={"secret": "encrypted-value-from-an-old-pod"})
    )

    fetched = client.get(f"/subscriptions/{subscription.id}")

    assert fetched.status_code == 200, fetched.text
    assert "secret" not in fetched.json()["subscription"]
    assert fetched.json()["subscription"]["secret_id"] == str(subscription.secret_id)


def _edit_body(subscription, **fields):
    return {
        "subscription": {
            "id": str(subscription.id),
            "name": "notify",
            "data": {"url": "https://example.com/hook"},
            **fields,
        }
    }


def test_an_edit_returns_only_the_value_it_set_and_never_caches_it(harness):
    client, cache, subscription = harness
    rotated = "whsec_rotated_value_set_by_this_request"

    with_value = client.put(
        f"/subscriptions/{subscription.id}",
        json=_edit_body(subscription, secret=rotated),
    )
    cached_after_rotation = list(cache.values())
    later_read = client.get(f"/subscriptions/{subscription.id}")
    without_value = client.put(
        f"/subscriptions/{subscription.id}", json=_edit_body(subscription)
    )

    assert with_value.status_code == 200, with_value.text
    assert with_value.json()["subscription"]["secret"] == rotated
    assert all(value.secret is None for value in cached_after_rotation)
    assert rotated not in later_read.text
    assert without_value.status_code == 200, without_value.text
    assert SECRET not in without_value.text
    assert all(value.secret is None for value in cache.values())


def test_reads_queries_and_toggles_never_return_the_value(harness):
    client, cache, subscription = harness

    responses = [
        client.get(f"/subscriptions/{subscription.id}"),
        client.post("/subscriptions/query", json={}),
        client.post(f"/subscriptions/{subscription.id}/start"),
        client.post(f"/subscriptions/{subscription.id}/stop"),
    ]

    for response in responses:
        assert response.status_code == 200, response.text
        assert SECRET not in response.text
    assert all(value.secret is None for value in cache.values())


def test_every_route_refuses_a_caller_without_the_permission(harness, monkeypatch):
    client, cache, subscription = harness
    calls = []

    async def deny(**kwargs):
        calls.append(kwargs["permission"])
        return False

    monkeypatch.setattr(router_module, "check_action_access", deny)

    responses = [
        client.get(f"/subscriptions/{subscription.id}"),
        client.post("/subscriptions/query", json={}),
        client.post(
            "/subscriptions/",
            json={
                "subscription": {
                    "name": "notify",
                    "data": {"url": "https://example.com/hook"},
                }
            },
        ),
        client.put(
            f"/subscriptions/{subscription.id}",
            json=_edit_body(subscription, secret="whsec_new_value_from_a_viewer"),
        ),
        client.post(f"/subscriptions/{subscription.id}/start"),
        client.post(f"/subscriptions/{subscription.id}/stop"),
    ]

    assert [response.status_code for response in responses] == [403] * 6
    assert calls == [Permission.VIEW_WEBHOOKS] * 2 + [Permission.EDIT_WEBHOOKS] * 4
    assert cache == {}
    assert _Service.calls == []


def test_a_caller_who_may_only_view_reads_but_never_writes(harness, monkeypatch):
    client, cache, subscription = harness

    async def view_only(**kwargs):
        return kwargs["permission"] == Permission.VIEW_WEBHOOKS

    monkeypatch.setattr(router_module, "check_action_access", view_only)

    reads = [
        client.get(f"/subscriptions/{subscription.id}"),
        client.post("/subscriptions/query", json={}),
    ]
    _Service.calls = []
    writes = [
        client.post(
            "/subscriptions/",
            json={
                "subscription": {
                    "name": "notify",
                    "data": {"url": "https://example.com/hook"},
                }
            },
        ),
        client.put(
            f"/subscriptions/{subscription.id}",
            json=_edit_body(subscription, secret="whsec_new_value_from_a_viewer"),
        ),
        client.post(f"/subscriptions/{subscription.id}/start"),
        client.post(f"/subscriptions/{subscription.id}/stop"),
    ]

    assert [response.status_code for response in reads] == [200, 200]
    assert [response.status_code for response in writes] == [403] * 4
    assert _Service.calls == []


def test_an_edit_echoes_only_the_request_value_even_when_it_is_empty(harness):
    client, _, subscription = harness

    response = client.put(
        f"/subscriptions/{subscription.id}", json=_edit_body(subscription, secret="")
    )

    assert response.status_code == 200, response.text
    assert SECRET not in response.text


@pytest.mark.parametrize("write", ["create", "edit", "delete", "start", "stop"])
def test_each_write_clears_both_list_entries(harness, write):
    """Pods of two releases read two different entries for the same list."""
    client, cache, subscription = harness
    lists = [
        ("webhooks", str(PROJECT_ID), key)
        for key in ("subscriptions", "subscriptions_without_secrets")
    ]
    cache.update(dict.fromkeys(lists, subscription))
    url = f"/subscriptions/{subscription.id}"
    writes = {
        "create": lambda: client.post(
            "/subscriptions/",
            json={
                "subscription": {
                    "name": "notify",
                    "data": {"url": "https://example.com/hook"},
                }
            },
        ),
        "edit": lambda: client.put(url, json=_edit_body(subscription)),
        "delete": lambda: client.delete(url),
        "start": lambda: client.post(f"{url}/start"),
        "stop": lambda: client.post(f"{url}/stop"),
    }

    response = writes[write]()

    assert response.is_success, response.text
    assert not set(lists) & set(cache)


def test_a_test_delivery_whose_secret_does_not_open_answers_503(harness):
    client, _, subscription = harness

    response = client.post(
        "/subscriptions/test", json={"subscription_id": str(subscription.id)}
    )

    assert response.status_code == 503, response.text
    assert response.json() == {
        "detail": "The secret of this webhook could not be opened."
    }
