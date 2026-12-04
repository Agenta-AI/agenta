"""The web's list of tools we ship keeps up with the SDK op catalog.

``SHIPPED_TOOL_NAMES`` in ``web/packages/agenta-shared/src/shippedTools.ts`` is kept by hand. The
web reads it to show our own wording for a tool, to give no "Always auto-approve" box to one of our
tools that the agent holds nowhere, and to keep our tools out of the ``/`` palette. An op the SDK
adds and the list lacks would read as a user's own tool. This test fails first.
"""

from __future__ import annotations

import re
from pathlib import Path

from agenta.sdk.agents.platform.op_catalog import PLATFORM_OPS

_SHIPPED_TOOLS_FILE = (
    Path(__file__).resolve().parents[8]
    / "web"
    / "packages"
    / "agenta-shared"
    / "src"
    / "shippedTools.ts"
)


def _shipped_tool_names() -> set[str]:
    source = _SHIPPED_TOOLS_FILE.read_text(encoding="utf-8")
    body = source.split("SHIPPED_TOOL_NAMES", 1)[1].split("])", 1)[0]
    return set(re.findall(r'"([a-z0-9_]+)"', body))


def test_every_sdk_op_is_in_the_web_shipped_tool_list():
    missing = sorted(set(PLATFORM_OPS) - _shipped_tool_names())
    assert not missing, f"add these ops to {_SHIPPED_TOOLS_FILE.name}: {missing}"
