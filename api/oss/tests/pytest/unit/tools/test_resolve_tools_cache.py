"""``resolve_tools`` reads the provider once, then serves repeat resolves from the cache.

Every agent turn resolves its tools again, so a second resolve of the same references
must not call the provider: not for the toolkit version a connection entry pins, not
for the catalog slice, and not for the action detail of a per-tool entry.
"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Optional
from uuid import uuid4

from agenta.sdk.agents.tools import GatewayToolConfig

from oss.src.core.tools import service as service_module
from oss.src.core.tools.dtos import (
    GatewayConnectionTool,
    ToolCatalogAction,
    ToolCatalogActionDetails,
)
from oss.src.core.tools.service import ToolsService
from oss.src.utils.caching import _deserialize, _serialize


class CountingProvider:
    def __init__(self):
        self.calls: list = []
        self.version = "20250827_00"

    async def resolve_toolkit_version(self, *, integration_key: str, version: str):
        self.calls.append(("resolve_toolkit_version", integration_key))
        return self.version

    async def list_all_actions(
        self, *, integration_key: str, toolkit_version: Optional[str] = None
    ):
        self.calls.append(("list_all_actions", integration_key, toolkit_version))
        return [
            ToolCatalogAction(
                key="GET_ISSUE",
                name="Get issue",
                provider_action_id="GITHUB_GET_ISSUE",
                read_only=True,
            )
        ]

    async def get_action(
        self,
        *,
        action_key: str,
        provider_action_id: str,
        toolkit_version: Optional[str] = None,
    ):
        self.calls.append(("get_action", provider_action_id, toolkit_version))
        return ToolCatalogActionDetails(
            key=action_key,
            name=action_key,
            provider_action_id=provider_action_id,
            description="Get one issue",
            read_only=True,
        )


def _service(monkeypatch, provider: CountingProvider):
    """A service on a fake provider and an in-memory cache that serializes like Redis."""
    store: dict = {}
    ttls: dict = {}

    def _key(namespace, key):
        return (namespace, tuple(sorted(key.items())))

    async def _get_cache(*, namespace, key, model=None, is_list=False, **_kwargs):
        raw = store.get(_key(namespace, key))
        return None if raw is None else _deserialize(raw, model=model, is_list=is_list)

    async def _set_cache(*, namespace, key, value, ttl=None, **_kwargs):
        store[_key(namespace, key)] = _serialize(value)
        ttls[_key(namespace, key)] = ttl

    monkeypatch.setattr(service_module, "get_cache", _get_cache)
    monkeypatch.setattr(service_module, "set_cache", _set_cache)

    service = object.__new__(ToolsService)
    service.adapter_registry = SimpleNamespace(get=lambda _key: provider)

    async def _connection(**_kwargs):
        return SimpleNamespace(provider_connection_id="acc_1", data={})

    monkeypatch.setattr(service, "resolve_connection_by_slug", _connection)
    monkeypatch.setattr(service, "_gateway_connection", _connection)
    return service, store, ttls


CONNECTION_ENTRY = GatewayConnectionTool.model_validate(
    {
        "type": "gateway_connection",
        "connection": {
            "provider": "composio",
            "integration": "github",
            "slug": "github-work",
        },
        "policy": {"permissions": {"default": "allow"}},
    }
)
TOOL_ENTRY = GatewayToolConfig(
    integration="github", action="GET_ISSUE", connection="github-work"
)


async def test_a_second_resolve_makes_no_provider_call(monkeypatch):
    provider = CountingProvider()
    service, _store, _ttls = _service(monkeypatch, provider)

    first = await service.resolve_tools(
        project_id=uuid4(), tools=[CONNECTION_ENTRY, TOOL_ENTRY]
    )
    assert provider.calls, "the first resolve must read the provider"

    provider.calls.clear()
    second = await service.resolve_tools(
        project_id=uuid4(), tools=[CONNECTION_ENTRY, TOOL_ENTRY]
    )

    assert provider.calls == []
    assert second == first
    assert second.gateway_connections[0].toolkit_version == "20250827_00"
    assert second.custom[0].description == "Get one issue"


async def test_the_pinned_version_is_cached_briefly(monkeypatch):
    provider = CountingProvider()
    service, _store, ttls = _service(monkeypatch, provider)

    await service.resolve_tools(project_id=uuid4(), tools=[CONNECTION_ENTRY])

    version_ttls = [
        ttl
        for (namespace, _key), ttl in ttls.items()
        if namespace == service_module._TOOLKIT_VERSION_CACHE_NAMESPACE
    ]
    assert version_ttls == [service_module._TOOLKIT_VERSION_CACHE_TTL_SECONDS]


async def test_action_detail_ttl_follows_the_version(monkeypatch):
    provider = CountingProvider()
    service, _store, ttls = _service(monkeypatch, provider)

    await service.get_action(
        provider_key="composio", integration_key="github", action_key="GET_ISSUE"
    )
    await service.get_action(
        provider_key="composio",
        integration_key="github",
        action_key="GET_ISSUE",
        toolkit_version="20250827_00",
    )

    action_ttls = {
        dict(key)["toolkit_version"]: ttl
        for (namespace, key), ttl in ttls.items()
        if namespace == service_module._ACTION_CACHE_NAMESPACE
    }
    # The alias moves, so its detail expires fast; a concrete version never changes.
    assert action_ttls == {
        "latest": service_module._TOOLKIT_VERSION_CACHE_TTL_SECONDS,
        "20250827_00": service_module.env.composio.catalog_cache_ttl_seconds,
    }


async def test_a_missing_action_is_not_cached(monkeypatch):
    provider = CountingProvider()
    service, store, _ttls = _service(monkeypatch, provider)

    async def _not_found(**_kwargs):
        provider.calls.append(("get_action",))
        return None

    provider.get_action = _not_found

    for _ in range(2):
        assert (
            await service.get_action(
                provider_key="composio",
                integration_key="github",
                action_key="GET_ISSUE",
            )
            is None
        )

    assert provider.calls.count(("get_action",)) == 2
    assert not any(
        namespace == service_module._ACTION_CACHE_NAMESPACE for namespace, _ in store
    )
