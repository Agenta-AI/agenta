"""Several accounts of one integration on one agent.

The resolver keys an account entry ``<integration>:<account>`` and adds ``run_tool.account``
only when an entry has an ``account``. The byte checks build the whole run request through the
real resolver and compare it with the golden file in canonical form (sorted keys, so only the
key order of the hand-ordered old golden is ignored), so an agent without accounts is proven to
send exactly the payload it sent before accounts existed.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from agenta.sdk.agents import HarnessKind, Message, PiAgentTemplate, ToolCallback
from agenta.sdk.agents.platform import AgentaGatewayToolResolver, gateway
from agenta.sdk.agents.platform.gateway import GatewayToolResolutionError
from agenta.sdk.agents.platform_instructions import compose_platform_instructions
from agenta.sdk.agents.tools import GatewayConnectionToolConfig
from agenta.sdk.agents.utils.wire import request_to_wire

_GOLDEN = Path(__file__).parent.parent / "golden"
_CALLBACK = ToolCallback(
    endpoint="https://api.example/tools/call", authorization="Access tok-123"
)


def _entry(integration, slug, *, account=None, default="allow", tools=None):
    raw = {
        "type": "gateway_connection",
        "connection": {
            "provider": "composio",
            "integration": integration,
            "slug": slug,
        },
        "policy": {"permissions": {"default": default, "tools": tools or {}}},
    }
    if account:
        raw["account"] = account
    return GatewayConnectionToolConfig.model_validate(raw)


def _slice(integration, version, tools):
    return {"integration": integration, "toolkit_version": version, "tools": tools}


_GITHUB = [
    {"key": "GET_ISSUE", "read_only": True},
    {"key": "CREATE_ISSUE", "read_only": False},
    {"key": "RUN_WORKFLOW"},
]
_GMAIL = [
    {"key": "FETCH_EMAILS", "read_only": True},
    {"key": "SEND_EMAIL", "read_only": False},
]
_SLACK = [{"key": "SEND_MESSAGE", "read_only": False}]


async def _wire_text(fake_http, connection, entries, slices, content):
    """The canonical text of the run request a Pi run of these entries sends."""
    fake_http(gateway, payload={"gateway_connections": slices})
    resolution = await AgentaGatewayToolResolver(
        connection=connection
    ).resolve_connections(entries, mode="allow_reads")
    policy = resolution.gateway_policy
    config = PiAgentTemplate(
        agents_md="You are a helpful assistant.",
        model="gpt-5.5",
        custom_tools=resolution.tool_specs,
        tool_callback=_CALLBACK,
        platform_instructions=compose_platform_instructions(
            policy.accounts_by_integration()
        ),
    )
    payload = request_to_wire(
        harness=HarnessKind.PI,
        sandbox="local",
        config=config,
        messages=[Message(role="user", content=content)],
        trace=None,
        session_id=None,
        gateway_policy=policy,
    )
    return _canonical(payload)


def _canonical(payload):
    return json.dumps(payload, sort_keys=True, ensure_ascii=False)


def _golden(name):
    return _canonical(json.loads((_GOLDEN / name).read_text("utf-8")))


async def test_an_agent_without_accounts_sends_the_old_golden_byte_for_byte(
    fake_http, connection
):
    text = await _wire_text(
        fake_http,
        connection,
        [
            _entry(
                "github",
                "github-work",
                tools={
                    "GET_ISSUE": "allow",
                    "CREATE_ISSUE": "ask",
                    "RUN_WORKFLOW": "deny",
                },
            )
        ],
        [_slice("github", "20250827_00", _GITHUB)],
        "close issue 12",
    )
    assert text == _golden("run_request.gateway_connection.json")


async def test_two_gmail_accounts_send_the_multi_account_golden_byte_for_byte(
    fake_http, connection
):
    text = await _wire_text(
        fake_http,
        connection,
        [
            _entry(
                "gmail", "gmail-main-7mx", account="work", tools={"SEND_EMAIL": "ask"}
            ),
            _entry(
                "gmail",
                "gmail-secondary-xyz",
                account="personal",
                tools={"SEND_EMAIL": "deny"},
            ),
            _entry("slack", "slack-main-q2c", default="ask"),
        ],
        [
            _slice("gmail", "20250901_00", _GMAIL),
            _slice("gmail", "20250901_00", _GMAIL),
            _slice("slack", "20250827_00", _SLACK),
        ],
        "reply from my work account",
    )
    assert text == _golden("run_request.gateway_connection.multi_account.json")


async def test_an_unavailable_account_is_left_out_and_the_other_keeps_its_name(
    fake_http, connection
):
    """The runner then still requires ``account`` for gmail, so ``personal`` is no default."""
    fake_http(
        gateway,
        payload={
            "gateway_connections": [_slice("gmail", "20250901_00", _GMAIL)],
            "unavailable_connections": [
                {
                    "provider": "composio",
                    "integration": "gmail",
                    "connection": "gmail-main-7mx",
                }
            ],
        },
    )
    resolution = await AgentaGatewayToolResolver(
        connection=connection
    ).resolve_connections(
        [
            _entry("gmail", "gmail-main-7mx", account="work"),
            _entry("gmail", "gmail-secondary-xyz", account="personal"),
        ],
        mode="allow_reads",
    )

    policy = resolution.gateway_policy
    assert list(policy.integrations) == ["gmail:personal"]
    assert policy.integrations["gmail:personal"].account == "personal"
    assert policy.accounts_by_integration() == {"gmail": ["personal"]}
    run_tool = next(s for s in resolution.tool_specs if s.name == "run_tool")
    assert "account" in run_tool.input_schema["properties"]


async def test_run_tool_keeps_account_while_every_account_needs_setup(
    fake_http, connection
):
    """The schema follows the configuration, so availability changes keep warm sessions."""
    fake_http(
        gateway,
        payload={
            "gateway_connections": [_slice("slack", "20250827_00", _SLACK)],
            "unavailable_connections": [
                {
                    "provider": "composio",
                    "integration": "gmail",
                    "connection": "gmail-main-7mx",
                },
                {
                    "provider": "composio",
                    "integration": "gmail",
                    "connection": "gmail-secondary-xyz",
                },
            ],
        },
    )
    resolution = await AgentaGatewayToolResolver(
        connection=connection
    ).resolve_connections(
        [
            _entry("gmail", "gmail-main-7mx", account="work"),
            _entry("gmail", "gmail-secondary-xyz", account="personal"),
            _entry("slack", "slack-main"),
        ],
        mode="allow_reads",
    )

    assert list(resolution.gateway_policy.integrations) == ["slack"]
    run_tool = next(s for s in resolution.tool_specs if s.name == "run_tool")
    assert "account" in run_tool.input_schema["properties"]


async def test_the_resolve_request_carries_the_account(fake_http, connection):
    capture = fake_http(
        gateway,
        payload={"gateway_connections": [_slice("gmail", "20250901_00", _GMAIL)]},
    )
    await AgentaGatewayToolResolver(connection=connection).resolve_connections(
        [_entry("gmail", "gmail-main-7mx", account="work")], mode="allow_reads"
    )
    assert capture["json"]["tools"][0]["account"] == "work"


async def test_accounts_whose_slices_disagree_on_the_toolkit_version_fail_the_run(
    fake_http, connection
):
    """The accounts share one catalog; two versions would compile one against the other."""
    fake_http(
        gateway,
        payload={
            "gateway_connections": [
                _slice("gmail", "20250901_00", _GMAIL),
                _slice("gmail", "20251001_00", _GMAIL),
            ]
        },
    )
    with pytest.raises(GatewayToolResolutionError, match="different toolkit versions"):
        await AgentaGatewayToolResolver(connection=connection).resolve_connections(
            [
                _entry("gmail", "gmail-main-7mx", account="work"),
                _entry("gmail", "gmail-secondary-xyz", account="personal"),
            ],
            mode="allow_reads",
        )
