"""Harness adapters: the neutral ``SessionConfig`` -> per-harness config translation.

Pi and Claude genuinely differ (Pi takes built-ins and never gates tool use; Claude has no
built-ins, delivers tools over MCP, and gates on a permission policy). The author's resolved
inline skills and instructions ride the neutral config unchanged. These tests lock that the
translation honors those differences and that ``make_harness`` validates support.
"""

from __future__ import annotations

import pytest

from agenta.sdk.agents import (
    AgentTemplate,
    ClaudeAgentTemplate,
    ClaudeHarness,
    ClientToolSpec,
    CodexAgentTemplate,
    CodexHarness,
    HarnessKind,
    MockAgentTemplate,
    MockHarness,
    PiAgentTemplate,
    PiHarness,
    ResolvedSandboxCredential,
    SessionConfig,
    ToolCallback,
    UnsupportedHarnessError,
    make_harness,
)
from agenta.sdk.agents.connections import EnvironmentCredentialBinding
from agenta.sdk.agents.platform_instructions import (
    AGENTA_PLATFORM_BASE,
    compose_platform_instructions,
    gateway_guidance,
)
from agenta.sdk.agents.adapters.harnesses import _normalize_tool_specs, _opt_str
from agenta.sdk.agents.tools import (
    CompiledTool,
    ResolvedGatewayIntegration,
    ResolvedGatewayPolicy,
)

_CALLBACK = ToolCallback(endpoint="https://api.example/tools/call", authorization=None)


def _session_config(**kwargs) -> SessionConfig:
    agent = kwargs.pop("agent", AgentTemplate(instructions="hi", model="m"))
    return SessionConfig(agent=agent, **kwargs)


# --------------------------------------------------------------------------- Pi


def test_pi_keeps_native_tools(make_env):
    harness = PiHarness(make_env(supported=[HarnessKind.PI]))
    config = _session_config(
        custom_tools=[{"name": "t", "callRef": "ref"}],
        tool_callback=_CALLBACK,
    )

    result = harness._to_harness_config(config)

    assert isinstance(result, PiAgentTemplate)
    assert result.custom_tools[0]["name"] == "t"
    assert result.tool_callback is _CALLBACK
    assert result.agents_md == "hi"
    assert result.model == "m"


def test_pi_threads_model_ref_so_connection_reaches_resolver(make_env):
    """Regression: a named custom connection's ``{mode, slug}`` must survive the adapter.

    ``_to_harness_config`` builds the wire-producing harness template. If it drops
    ``model_ref`` (passing only the plain ``model`` string), the connection resolver never
    sees the slug, so it cannot select the OpenAI-compatible custom connection (the run then
    falls back to a default provider). Author intent itself no longer rides the ``/run``
    wire — only the resolved ``modelConnection`` (route + typed credentials) does.
    """
    harness = PiHarness(make_env(supported=[HarnessKind.PI]))
    agent = AgentTemplate(
        instructions="hi",
        model={
            "model": "gpt-4o-mini",
            "connection": {"mode": "agenta", "slug": "my-compat"},
        },
    )

    result = harness._to_harness_config(_session_config(agent=agent))

    assert result.model_ref is not None
    assert result.model_ref.connection.slug == "my-compat"
    # Unresolved author intent never rides the wire; only a resolved connection would.
    assert result.wire_model_connection() == {}


def test_pi_reads_its_harness_extras_slice(make_env):
    harness = PiHarness(make_env(supported=[HarnessKind.PI]))
    agent = AgentTemplate(
        instructions="hi",
        harness_extras={"system": "You are Pi.", "append_system": "Be terse."},
    )
    config = _session_config(agent=agent)

    result = harness._to_harness_config(config)

    assert result.system == "You are Pi."
    assert result.append_system == "Be terse."
    # The Pi prompt overrides reach the wire.
    assert result.wire_prompt() == {
        "systemPrompt": "You are Pi.",
        "appendSystemPrompt": "Be terse.",
    }


def test_pi_drops_blank_harness_extras(make_env):
    harness = PiHarness(make_env(supported=[HarnessKind.PI]))
    agent = AgentTemplate(
        instructions="hi",
        harness_extras={"system": "   ", "append_system": ""},
    )

    result = harness._to_harness_config(_session_config(agent=agent))

    assert result.system is None
    assert result.append_system is None
    assert result.wire_prompt() == {}


# ------------------------------------------------------------------------- Claude


def test_claude_has_no_builtins(make_env):
    harness = ClaudeHarness(make_env(supported=[HarnessKind.CLAUDE]))
    config = _session_config(
        custom_tools=[{"name": "t", "callRef": "ref"}],
        permission_default="deny",
    )

    result = harness._to_harness_config(config)

    assert isinstance(result, ClaudeAgentTemplate)
    assert not hasattr(result, "builtin_tools")  # Claude has no built-in tools at all
    assert result.custom_tools[0]["name"] == "t"
    assert result.permission_default == "deny"


def test_claude_carries_skills_for_project_local_materialization(make_env):
    harness = ClaudeHarness(make_env(supported=[HarnessKind.CLAUDE]))
    skill = {
        "name": "release-notes",
        "description": "Draft release notes.",
        "body": "Read the changelog, then write notes.",
    }
    config = _session_config(
        agent=AgentTemplate(instructions="hi", model="m", skills=[skill])
    )

    result = harness._to_harness_config(config)

    # Claude keeps resolved inline packages on the config. The runner materializes them under
    # `.claude/skills/<name>` in the session cwd, matching Claude's project-local skill layout.
    assert [s.name for s in result.skills] == ["release-notes"]
    assert result.wire_skills()["skills"][0]["name"] == "release-notes"


def test_claude_threads_permissions_and_renders_settings_file(make_env):
    import json

    harness = ClaudeHarness(make_env(supported=[HarnessKind.CLAUDE]))
    permissions = {
        "default_mode": "acceptEdits",
        "allow": ["Read"],
        "deny": ["Write", "Edit"],
    }
    agent = AgentTemplate(instructions="hi", model="m", harness_permissions=permissions)

    result = harness._to_harness_config(_session_config(agent=agent))

    # The harness's first-class `permissions` slice is threaded onto the config; the claude
    # config's `wire_harness_files` (the Python claude adapter) renders it into a settings file.
    assert result.harness_permissions == permissions
    wire = result.wire_harness_files()
    assert wire["harnessFiles"][0]["path"] == ".claude/settings.json"
    assert json.loads(wire["harnessFiles"][0]["content"]) == {
        "permissions": {
            "defaultMode": "acceptEdits",
            "allow": ["Read"],
            "deny": ["Write", "Edit"],
        }
    }


def test_claude_without_permissions_renders_no_files(make_env):
    harness = ClaudeHarness(make_env(supported=[HarnessKind.CLAUDE]))

    result = harness._to_harness_config(_session_config())

    assert result.harness_permissions == {}
    assert result.wire_harness_files() == {}


# -------------------------------------------------------------------------- Codex


def test_codex_has_no_builtins(make_env):
    harness = CodexHarness(make_env(supported=[HarnessKind.CODEX]))
    config = _session_config(
        custom_tools=[{"name": "t", "callRef": "ref"}],
        permission_default="deny",
    )

    result = harness._to_harness_config(config)

    assert isinstance(result, CodexAgentTemplate)
    assert not hasattr(result, "builtin_tools")  # Codex has no built-in tools at all
    assert result.custom_tools[0]["name"] == "t"
    assert result.permission_default == "deny"


def test_codex_managed_renders_file_free_provider_block(make_env):
    # An unresolved connection defaults to MANAGED, which renders the file-free auth provider block
    # (env_key OPENAI_API_KEY) even with no authored options (D-002 final ruling). No credential in
    # the file; codex reads the key from the daemon env at request time.
    harness = CodexHarness(make_env(supported=[HarnessKind.CODEX]))

    result = harness._to_harness_config(_session_config())
    files = result.wire_harness_files()["harnessFiles"]

    assert len(files) == 1
    assert files[0]["path"] == ".codex/config.toml"
    content = files[0]["content"]
    assert 'model_provider = "agenta-openai"' in content
    assert "[model_providers.agenta-openai]" in content
    assert 'env_key = "OPENAI_API_KEY"' in content


# ---------------------------------------------------------------------------- Mock


def test_mock_has_no_tools(make_env):
    harness = MockHarness(make_env(supported=[HarnessKind.MOCK]))
    config = _session_config(
        custom_tools=[{"name": "t", "callRef": "ref"}],
        permission_default="deny",
    )

    result = harness._to_harness_config(config)

    assert isinstance(result, MockAgentTemplate)
    assert result.wire_tools() == {}


def test_mock_reads_its_harness_extras_slice_into_behavior_and_kwargs(make_env):
    harness = MockHarness(make_env(supported=[HarnessKind.MOCK]))
    agent = AgentTemplate(
        instructions="hi",
        harness_extras={"behavior": "echo", "kwargs": {"text": "hello"}},
    )

    result = harness._to_harness_config(_session_config(agent=agent))

    assert result.behavior == "echo"
    assert result.behavior_kwargs == {"text": "hello"}


def test_mock_drops_a_blank_behavior_and_a_non_dict_kwargs(make_env):
    harness = MockHarness(make_env(supported=[HarnessKind.MOCK]))
    agent = AgentTemplate(
        instructions="hi",
        harness_extras={"behavior": "   ", "kwargs": "not-a-dict"},
    )

    result = harness._to_harness_config(_session_config(agent=agent))

    assert result.behavior is None
    assert result.behavior_kwargs == {}


def test_mock_renders_its_behavior_into_a_generic_harness_file(make_env):
    import json

    harness = MockHarness(make_env(supported=[HarnessKind.MOCK]))
    agent = AgentTemplate(
        instructions="hi",
        harness_extras={"behavior": "score", "kwargs": {"score": 0.9}},
    )

    result = harness._to_harness_config(_session_config(agent=agent))
    wire = result.wire_harness_files()

    assert wire["harnessFiles"][0]["path"] == ".agenta/mock.json"
    assert json.loads(wire["harnessFiles"][0]["content"]) == {
        "behavior": "score",
        "kwargs": {"score": 0.9},
    }


def test_mock_is_sandbox_agent_supported():
    # The runner drives Mock in-process (no subprocess), but it is still the sandbox-agent
    # backend that reaches it, like Pi/Claude/Codex/Agenta.
    from agenta.sdk.agents import SandboxAgentBackend

    assert SandboxAgentBackend(url="http://runner").supports(HarnessKind.MOCK)


# --------------------------------------------------------------- _normalize_tool_specs


def test_compat_normalize_tool_specs_returns_typed_specs():
    specs = [
        {"name": "keep", "callRef": "r1"},  # missing description + inputSchema
        {
            "name": "full",
            "description": "d",
            "inputSchema": {"type": "object", "properties": {"x": {}}},
            "callRef": "r2",
        },
    ]

    out = _normalize_tool_specs(specs)

    assert [spec.name for spec in out] == ["keep", "full"]
    # description falls back to the name; inputSchema falls back to an empty object schema.
    assert out[0].description == "keep"
    assert out[0].input_schema == {"type": "object", "properties": {}}
    assert out[0].call_ref == "r1"
    # provided values are preserved.
    assert out[1].description == "d"
    assert out[1].input_schema["properties"] == {"x": {}}


def test_harness_accepts_typed_tool_specs_without_normalizing_dicts(make_env):
    harness = PiHarness(make_env(supported=[HarnessKind.PI]))
    spec = ClientToolSpec(name="pick", description="Pick")
    result = harness._to_harness_config(_session_config(tool_specs=[spec]))
    assert result.tool_specs == [spec]


def test_normalize_tool_specs_empty():
    assert _normalize_tool_specs([]) == []
    assert _normalize_tool_specs(None) == []


def test_opt_str_keeps_only_nonempty_strings():
    assert _opt_str("hi") == "hi"
    assert _opt_str("  ") is None
    assert _opt_str("") is None
    assert _opt_str(None) is None
    assert _opt_str(123) is None


# -------------------------------------------------------------------- make_harness


def test_make_harness_maps_string_to_class(make_env):
    env = make_env(
        supported=[
            HarnessKind.PI,
            HarnessKind.CLAUDE,
            HarnessKind.CODEX,
            HarnessKind.MOCK,
        ]
    )
    assert isinstance(make_harness("pi_core", env), PiHarness)
    assert isinstance(
        make_harness("PI_CORE", env), PiHarness
    )  # coerced, case-insensitive
    assert isinstance(make_harness("claude", env), ClaudeHarness)
    assert isinstance(make_harness(HarnessKind.CLAUDE, env), ClaudeHarness)
    assert isinstance(make_harness("codex", env), CodexHarness)
    assert isinstance(make_harness(HarnessKind.CODEX, env), CodexHarness)
    # The removed experiment's spelling still resolves (to plain Pi) for old stored configs.
    assert isinstance(make_harness("pi_agenta", env), PiHarness)
    assert isinstance(make_harness("mock", env), MockHarness)
    assert isinstance(make_harness(HarnessKind.MOCK, env), MockHarness)


# ------------------------------------------------- gateway connection prompt guidance


_GATEWAY_POLICY = ResolvedGatewayPolicy(
    integrations={
        "github": ResolvedGatewayIntegration(
            provider="composio",
            connection="github-work",
            toolkit_version="20250827_00",
            tools={"GET_ISSUE": CompiledTool(permission="allow", read_only=True)},
        ),
        "slack": ResolvedGatewayIntegration(
            provider="composio",
            connection="slack-main",
            toolkit_version="20250827_00",
            tools={"SEND_MESSAGE": CompiledTool(permission="ask", read_only=False)},
        ),
    }
)

# Author fields stay unchanged while every harness gets the same platform instruction value.
_AUTHOR_APPEND = "Be terse."
_AUTHOR_INSTRUCTIONS = "My project rules."
_HARNESS_CASES = [
    (PiHarness, HarnessKind.PI),
    (ClaudeHarness, HarnessKind.CLAUDE),
    (CodexHarness, HarnessKind.CODEX),
    (MockHarness, HarnessKind.MOCK),
]


def test_every_registered_harness_declares_a_guidance_carrier():
    """A new harness must not silently get the two tools with no instructions.

    The cases above are hand-written, so without this the fifth harness someone registers
    gets `search_tools` and `run_tool`, no guidance, and a green test run.
    """
    from agenta.sdk.agents.adapters.harnesses import _HARNESSES

    assert {kind for _cls, kind in _HARNESS_CASES} == set(_HARNESSES)


def _guidance_agent() -> AgentTemplate:
    return AgentTemplate(
        instructions=_AUTHOR_INSTRUCTIONS,
        model="m",
        harness_extras={"append_system": _AUTHOR_APPEND},
    )


@pytest.mark.parametrize("harness_cls,kind", _HARNESS_CASES)
def test_platform_instructions_reach_every_harness(make_env, harness_cls, kind):
    """Every harness gets the same two derived tools, so every one gets the instructions.

    The adapter emits one common string and keeps every author prompt field unchanged.
    """
    harness = harness_cls(make_env(supported=[kind]))
    config = _session_config(
        agent=_guidance_agent(),
        gateway_policy=_GATEWAY_POLICY,
        sandbox_credentials=[
            ResolvedSandboxCredential(
                binding=EnvironmentCredentialBinding(name="GITHUB_TOKEN"),
                value="never-render-this-secret",
            )
        ],
    )

    result = harness._to_harness_config(config)

    instructions = result.platform_instructions
    assert instructions.startswith(AGENTA_PLATFORM_BASE)
    assert "search_tools" in instructions
    assert "run_tool" in instructions
    # The configured integration names read as EXAMPLES, so a stale list stays honest.
    assert "github, slack" in instructions
    assert "Others may exist" in instructions
    assert "`GITHUB_TOKEN`" in instructions
    assert "never-render-this-secret" not in instructions
    assert "Do not inspect or enumerate the environment" in instructions
    # The credential rules ride the always-on base; the `request_secret` flow is named with an
    # availability hedge because the tool ships through the build kit.
    flat = " ".join(instructions.split())
    assert "Never ask the person to paste a credential into chat" in flat
    assert "do not ask again unless they say to retry" in flat
    assert result.agents_md == _AUTHOR_INSTRUCTIONS
    if isinstance(result, PiAgentTemplate):
        assert result.append_system == _AUTHOR_APPEND
    assert result.wire_platform_instructions() == {"platformInstructions": instructions}


@pytest.mark.parametrize("harness_cls,kind", _HARNESS_CASES)
def test_platform_base_without_a_connection(make_env, harness_cls, kind):
    """Every harness gets the common base without an inapplicable gateway section."""
    harness = harness_cls(make_env(supported=[kind]))
    config = _session_config(agent=_guidance_agent())

    result = harness._to_harness_config(config)

    assert result.platform_instructions == AGENTA_PLATFORM_BASE
    assert result.wire_platform_instructions() == {
        "platformInstructions": AGENTA_PLATFORM_BASE
    }
    assert "search_tools" not in result.platform_instructions
    assert result.agents_md == _AUTHOR_INSTRUCTIONS


def test_pi_prompt_strings_stay_purely_authored(make_env):
    """Pi's guidance carrier is ``appendSystemPrompt``, but the SDK no longer splices it:
    both prompt strings leave the adapter exactly as the author wrote them, and the field
    carries the platform half for the runner to splice at build time."""
    harness = PiHarness(make_env(supported=[HarnessKind.PI]))
    config = _session_config(agent=_guidance_agent(), gateway_policy=_GATEWAY_POLICY)

    result = harness._to_harness_config(config)

    assert result.agents_md == _AUTHOR_INSTRUCTIONS
    assert result.append_system == _AUTHOR_APPEND
    assert result.platform_instructions is not None
    assert "search_tools" in result.platform_instructions


def test_gateway_guidance_is_never_stored_in_the_revision(make_env):
    """It is derived at resolve time, like the two tools it describes."""
    harness = PiHarness(make_env(supported=[HarnessKind.PI]))
    agent = _guidance_agent()
    config = _session_config(agent=agent, gateway_policy=_GATEWAY_POLICY)

    result = harness._to_harness_config(config)

    assert result.platform_instructions is not None
    assert "search_tools" in result.platform_instructions
    assert agent.instructions == _AUTHOR_INSTRUCTIONS
    assert agent.harness_extras == {"append_system": _AUTHOR_APPEND}


def test_gateway_guidance_carries_all_six_prompt_items():
    """Every item runtime-tools.md "Prompt guidance" fixes for V1, in one focused test.

    The per-harness tests above prove the section REACHES each prompt surface; this proves
    the section actually says the six things. A rewrite that drops one, for example the
    single-retry rule, changes model behavior in a way no placement test would catch.
    """
    section = gateway_guidance({"github": [], "slack": []})

    # 1. The configured integration names, framed as examples so a stale list stays honest.
    assert "some of the integrations you have: github, slack" in section
    assert "Others may exist" in section
    # 2. Search once per task, with a concrete description, and no equivalent repeats.
    assert "Search once per task, with a concrete description" in section
    assert "Never repeat an\n  equivalent query" in section
    # The empty result is a refine-once instruction, not a stop: the runner's own message
    # asks for a more specific description, so the guidance must not contradict it.
    assert "Refine the query ONCE and" in section
    # 3. Use only a returned integration and tool key.
    assert (
        "Use only an integration and a tool key that a search result returned"
        in section
    )
    assert "Never invent one." in section
    # 4. Copy the arguments from the returned schema.
    assert (
        "Copy the arguments from the input schema the search result returned" in section
    )
    # 5. Retry a temporary search failure at most once.
    assert "retry it once and no more" in section
    # 6. Stop searching once a result is usable.
    assert "Stop searching once a result is usable" in section
    # And the two tools the six items are about.
    assert "`search_tools`" in section
    assert "`run_tool`" in section


def test_gateway_guidance_names_accounts_only_for_an_agent_with_accounts():
    """An agent without account names keeps today's section; one with them gets the rules."""
    plain = gateway_guidance({"gmail": [], "slack": []})
    named = gateway_guidance({"gmail": ["work", "personal"], "slack": []})

    assert "some of the integrations you have: gmail, slack." in plain
    assert "account" not in plain
    assert "some of the integrations you have: gmail (personal, work), slack." in named
    assert "needs `account` on every `run_tool`" in named
    assert "Every other refusal is final." in named
    assert named.startswith(
        plain.replace("gmail, slack", "gmail (personal, work), slack")
    )


def test_gateway_guidance_is_absent_for_an_empty_policy():
    assert gateway_guidance({}) is None


def test_platform_instruction_composition_is_deterministic():
    expected = compose_platform_instructions(
        {"github": [], "slack": []}, ["Z_TOKEN", "A_TOKEN"]
    )
    assert (
        compose_platform_instructions(
            {"slack": [], "github": []}, ["A_TOKEN", "Z_TOKEN", "A_TOKEN"]
        )
        == expected
    )
    assert expected.index("`A_TOKEN`, `Z_TOKEN`") < expected.index(
        "## Connected integrations"
    )


@pytest.mark.parametrize("harness_cls,kind", _HARNESS_CASES)
def test_gateway_policy_stays_out_of_every_harness_config(make_env, harness_cls, kind):
    """Runner policy stays neutral while harnesses receive only names for guidance."""
    harness = harness_cls(make_env(supported=[kind]))
    config = _session_config(gateway_policy=_GATEWAY_POLICY)

    result = harness._to_harness_config(config)

    assert config.gateway_policy is _GATEWAY_POLICY
    assert config.gateway_accounts_by_integration == {"github": [], "slack": []}
    assert not hasattr(result, "gateway_policy")


def test_no_gateway_policy_gives_harness_no_policy_or_integration_names(make_env):
    harness = PiHarness(make_env(supported=[HarnessKind.PI]))
    config = _session_config()
    result = harness._to_harness_config(config)

    assert config.gateway_accounts_by_integration == {}
    assert not hasattr(result, "gateway_policy")


def test_make_harness_unsupported_backend_raises(make_env):
    env = make_env(supported=[HarnessKind.PI])  # backend cannot drive Claude
    with pytest.raises(UnsupportedHarnessError):
        make_harness("claude", env)


def test_make_harness_unknown_name_raises(make_env):
    env = make_env(supported=[HarnessKind.PI])
    with pytest.raises(ValueError):
        make_harness("bogus", env)
