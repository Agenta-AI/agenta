"""A catalog listing whose body is not the documented shape is an adapter error."""

from __future__ import annotations

import httpx
import pytest

from oss.src.core.tools.exceptions import AdapterError
from oss.src.core.tools.providers.composio.adapter import ComposioToolsAdapter


class _Answer:
    """Stands in for the adapter's httpx client and answers one fixed body."""

    def __init__(self, content: bytes):
        self._content = content

    async def get(self, url, **kwargs):
        return httpx.Response(
            200, content=self._content, request=httpx.Request("GET", url)
        )


def _adapter(content: bytes) -> ComposioToolsAdapter:
    adapter = ComposioToolsAdapter(api_key="k", api_url="https://x/api/v3.1")
    adapter._client = _Answer(content)
    return adapter


@pytest.mark.parametrize(
    "content",
    [
        b"<html>maintenance</html>",
        b'"not a listing"',
        b"[1, 2]",
        # A field of the wrong type in an item of the right shape.
        b'{"items": [{"slug": 7, "name": "Bad"}]}',
    ],
)
async def test_a_listing_body_of_another_shape_is_an_adapter_error(content):
    with pytest.raises(AdapterError):
        await _adapter(content).list_actions(integration_key="hackernews")
