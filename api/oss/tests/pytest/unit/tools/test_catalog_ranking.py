"""Ranking one integration's catalog for a scoped search the provider answered elsewhere."""

from oss.src.core.tools.discovery import rank_catalog_entries
from oss.src.core.tools.dtos import ToolCatalogEntry


def _entry(key: str, description: str = "") -> ToolCatalogEntry:
    return ToolCatalogEntry(
        key=key,
        provider_action_id=f"REDIS_{key}",
        description=description or None,
        input_schema={"type": "object", "properties": {}},
    )


def test_a_plural_in_es_still_meets_its_singular():
    """``caches`` meets ``cache``; ``fetches`` and ``searches`` still count as actions."""
    results = rank_catalog_entries("list cache", "redis", [_entry("LIST_CACHES")])

    assert [result.tool for result in results] == ["LIST_CACHES"]


def test_an_inflected_action_word_is_not_a_match():
    results = rank_catalog_entries(
        "searches weather", "redis", [_entry("GET_KEY", "Searches keys.")]
    )

    assert results == []
