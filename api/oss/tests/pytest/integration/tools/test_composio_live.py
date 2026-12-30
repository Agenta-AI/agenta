"""Checks against the live Composio API for discovery and toolkit scoping."""

from __future__ import annotations

import os

import httpx
import pytest

from oss.src.core.tools.discovery import translate_runtime_search
from oss.src.core.tools.providers.composio.adapter import ComposioToolsAdapter


_API_KEY = os.getenv("COMPOSIO_API_KEY")
pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(not _API_KEY, reason="COMPOSIO_API_KEY is not set"),
]

V31 = "https://backend.composio.dev/api/v3.1"
# Composio error code for a slug that does not exist at the requested scope. A
# missing connected account is a DIFFERENT 404 (code 1810) and means "found".
TOOL_NOT_FOUND = 2401


@pytest.fixture
def _require_integration_database():
    """Override the layer's database fixture for these provider-only checks."""


class TestSearchSlugsResolveUnderPinnedScope:
    """A slug from COMPOSIO_SEARCH_TOOLS must resolve+execute under the pinned scope.

    Uses ``GMAIL_GET_DRAFT`` / ``GOOGLESHEETS_VALUES_GET`` — real slugs the search
    tool recommends that 404 (Tool_ToolNotFound) on the v3 default but resolve on
    v3.1. If the tools adapter regresses to v3 these assertions fail with 2401.
    """

    _HEADERS = {"x-api-key": _API_KEY or "", "Content-Type": "application/json"}
    # Slugs empirically confirmed to disagree between v3 default and v3.1 (#5174).
    _SEARCH_SLUGS = [
        "GMAIL_GET_DRAFT",
        "GMAIL_UPDATE_DRAFT",
        "GOOGLESHEETS_VALUES_GET",
        "GOOGLESHEETS_VALUES_UPDATE",
        "NOTION_UPSERT_ROW_DATABASE",
    ]

    def test_search_slugs_get_resolve(self):
        base = V31
        with httpx.Client(timeout=30) as c:
            for slug in self._SEARCH_SLUGS:
                r = c.get(f"{base}/tools/{slug}", headers=self._HEADERS)
                assert r.status_code == 200, (
                    f"{slug} did not GET-resolve under {base}: "
                    f"{r.status_code} {r.text[:200]}"
                )

    def test_search_slugs_execute_resolve(self):
        base = V31
        with httpx.Client(timeout=30) as c:
            for slug in self._SEARCH_SLUGS:
                r = c.post(
                    f"{base}/tools/execute/{slug}",
                    headers=self._HEADERS,
                    json={"arguments": {}, "user_id": "pytest-nonexistent-user"},
                )
                # Missing connected account (1810) is fine — it proves the slug was
                # FOUND. The regression is Tool_ToolNotFound (2401), which must not occur.
                code = None
                if r.status_code != 200:
                    code = (r.json().get("error") or {}).get("code")
                assert code != TOOL_NOT_FOUND, (
                    f"{slug} 404'd as Tool_ToolNotFound under {base} — discover/execute "
                    f"version scopes disagree again (#5174)"
                )

    def test_v3_default_still_rejects_these_slugs(self):
        # Guards the premise: on v3 these slugs genuinely 404 as Tool_ToolNotFound,
        # so the pinning above is load-bearing and not a no-op.
        base = "https://backend.composio.dev/api/v3"
        with httpx.Client(timeout=30) as c:
            offenders = []
            for slug in self._SEARCH_SLUGS:
                r = c.get(f"{base}/tools/{slug}", headers=self._HEADERS)
                if (
                    r.status_code == 404
                    and (r.json().get("error") or {}).get("code") == TOOL_NOT_FOUND
                ):
                    offenders.append(slug)
            assert offenders, (
                "Expected at least one search slug to be missing on the v3 default; "
                "if none are, Composio changed its scoping and the pin may be revisitable."
            )


async def test_the_provider_biases_a_search_towards_the_toolkit():
    """The filter is only worth sending if the provider reacts to it at all.

    Measured against the live provider on 2026-08-27: ``toolkits`` biases the ranking
    but does not restrict it. A search scoped to ``slack`` still answers with
    ``MSG91_SEND_SMS`` or ``TELEGRAM_SEND_MESSAGE``, and the neighbouring toolkits vary
    between two identical calls. So the provider is not the boundary, and this test
    does not pretend it is. It checks that the requested toolkit survives the filter,
    and that translation is what makes the answer single-integration.

    A field name the provider ignored outright would drop the requested toolkit from
    the answer, which is what the second assertion would notice.
    """
    adapter = ComposioToolsAdapter(api_key=os.environ["COMPOSIO_API_KEY"])
    try:
        result = await adapter.search_capabilities(
            use_cases=["send a message"],
            user_id="pytest-toolkit-scope",
            toolkits=["slack"],
        )
    finally:
        await adapter.close()

    toolkits = {
        toolkit.lower() for entry in result.results for toolkit in entry.toolkits
    }
    assert toolkits, "the provider returned no toolkit for a scoped search"
    assert "slack" in toolkits, (
        f"the requested toolkit is absent from a scoped search: {sorted(toolkits)}"
    )

    translated = translate_runtime_search(result, integration="slack")
    assert translated, "translation dropped every result of a scoped search"
    assert {entry.integration for entry in translated} == {"slack"}
