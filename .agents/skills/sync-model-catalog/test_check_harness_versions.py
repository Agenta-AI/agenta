"""Unit tests for `check_harness_versions.py`. No network: the probes are replaced.

Run: uv run --with pytest pytest .agents/skills/sync-model-catalog/test_check_harness_versions.py
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import check_harness_versions as harness  # noqa: E402

CATALOG = {"openai-codex/gpt-6.2-sol", "openai-codex/gpt-6-luna"}

PINNED = {
    "pi_coding_agent": "1.5.2",
    "pi_acp": "0.0.29",
    "claude_agent_acp": "0.109.0",
    "codex_acp": "2.8.0",
    "openai_codex": "0.170.0",
}


def test_version_order_is_numeric():
    assert harness.is_newer("1.10.0", "1.9.2")
    assert harness.is_newer("0.172.0", "0.170.0")
    assert not harness.is_newer("1.7.0", "1.7.0")
    assert not harness.is_newer("2.8.0", "2.12.1")


def test_pins_are_read_from_dependencies_and_runtime_pins():
    package_json = {
        "runtimeAgentPins": {
            "@agentclientprotocol/codex-acp": "2.8.0",
            "@openai/codex": "0.170.0",
        },
        "dependencies": {
            "@agentclientprotocol/claude-agent-acp": "0.109.0",
            "@earendil-works/pi-coding-agent": "1.5.2",
            "pi-acp": "0.0.29",
        },
    }

    assert harness.pinned_versions(package_json) == PINNED


def test_no_newer_release_means_no_probe(monkeypatch, tmp_path):
    def fail(*_):
        raise AssertionError("no probe should run")

    monkeypatch.setattr(harness, "pi_codex_models", fail)
    monkeypatch.setattr(harness, "codex_list_models", fail)
    monkeypatch.setattr(harness, "claude_sdk_version", fail)

    result = harness.check(PINNED, PINNED, "1.5.2", tmp_path, CATALOG, {})

    assert result["updates_needed"] == []
    assert not any(package["newer"] for package in result["packages"].values())


def test_a_new_codex_model_needs_the_codex_update(monkeypatch, tmp_path):
    builds = {
        "0.170.0": ["gpt-6.2-sol", "gpt-6-luna"],
        "0.172.0": ["gpt-6.3-sol", "gpt-6.2-sol", "gpt-6-luna"],
    }
    monkeypatch.setattr(harness, "codex_list_models", lambda v, _: builds[v])
    latest = {**PINNED, "openai_codex": "0.172.0", "codex_acp": "2.12.1"}

    result = harness.check(PINNED, latest, "1.5.2", tmp_path, CATALOG, {})

    assert result["updates_needed"] == [
        {
            "harness": "codex",
            "versions": {
                "@openai/codex": "0.172.0",
                "@agentclientprotocol/codex-acp": "2.12.1",
            },
            "models": ["gpt-6.3-sol"],
            "cases": [
                "codex,openai,gpt-6.3-sol,gateway",
                "codex,openai,gpt-6.3-sol,subscription",
            ],
        }
    ]


def test_a_newer_pi_without_new_subscription_models_needs_no_update(
    monkeypatch, tmp_path
):
    monkeypatch.setattr(harness, "pi_ai_version", lambda version: version)
    monkeypatch.setattr(harness, "pi_codex_models", lambda version: ["gpt-6-luna"])
    latest = {**PINNED, "pi_coding_agent": "1.7.0"}

    result = harness.check(PINNED, latest, "1.5.2", tmp_path, CATALOG, {})

    assert result["updates_needed"] == []
    assert result["errors"] == []


def test_a_registry_error_while_resolving_versions_is_an_error(monkeypatch, tmp_path):
    def offline(_version):
        raise OSError("registry unreachable")

    monkeypatch.setattr(harness, "pi_ai_version", offline)
    latest = {**PINNED, "pi_coding_agent": "1.7.0"}

    result = harness.check(PINNED, latest, "1.5.2", tmp_path, CATALOG, {})

    assert result["errors"] == [
        {"harness": "pi_core", "error": "OSError: registry unreachable"}
    ]


def test_a_failed_probe_is_an_error_and_the_others_still_run(monkeypatch, tmp_path):
    def broken(_version, _work_dir):
        raise RuntimeError("no Claude login")

    monkeypatch.setattr(harness, "claude_sdk_version", lambda acp: f"sdk-for-{acp}")
    monkeypatch.setattr(harness, "claude_models", broken)
    monkeypatch.setattr(
        harness,
        "codex_list_models",
        lambda v, _: ["a"] if v == "0.170.0" else ["a", "b"],
    )
    latest = {**PINNED, "claude_agent_acp": "0.113.0", "openai_codex": "0.172.0"}

    result = harness.check(PINNED, latest, "1.5.2", tmp_path, CATALOG, {})

    assert result["errors"] == [
        {"harness": "claude", "error": "RuntimeError: no Claude login"}
    ]
    assert [update["harness"] for update in result["updates_needed"]] == ["codex"]


def test_a_pi_model_the_catalog_lacks_needs_no_update(monkeypatch, tmp_path):
    monkeypatch.setattr(harness, "pi_ai_version", lambda version: version)
    monkeypatch.setattr(
        harness,
        "pi_codex_models",
        lambda version: (
            ["gpt-6-luna"] if version == "1.5.2" else ["gpt-6-luna", "gpt-7"]
        ),
    )
    latest = {**PINNED, "pi_coding_agent": "1.7.0"}

    result = harness.check(PINNED, latest, "1.5.2", tmp_path, CATALOG, {})

    assert result["updates_needed"] == []


def test_an_update_an_open_pull_request_already_makes_is_pending(monkeypatch, tmp_path):
    monkeypatch.setattr(harness, "pi_ai_version", lambda version: version)
    monkeypatch.setattr(
        harness,
        "pi_codex_models",
        lambda version: (
            ["gpt-6-luna"] if version == "1.5.2" else ["gpt-6.2-sol", "gpt-6-luna"]
        ),
    )
    latest = {**PINNED, "pi_coding_agent": "1.7.0"}
    open_pins = {"@earendil-works/pi-coding-agent": [(8700, "1.6.0"), (8783, "1.7.0")]}

    result = harness.check(PINNED, latest, "1.5.2", tmp_path, CATALOG, open_pins)

    assert result["updates_needed"] == []
    assert result["pending"] == [
        {
            "harness": "pi_core",
            "versions": {"@earendil-works/pi-coding-agent": "1.7.0"},
            "models": ["gpt-6.2-sol"],
            "cases": ["pi_core,openai-codex,openai-codex/gpt-6.2-sol,subscription"],
            "pull_request": 8783,
        }
    ]


def test_a_pull_request_that_makes_only_part_of_an_update_does_not_make_it_pending(
    monkeypatch, tmp_path
):
    monkeypatch.setattr(harness, "pi_ai_version", lambda version: version)
    monkeypatch.setattr(
        harness,
        "pi_codex_models",
        lambda version: (
            ["gpt-6-luna"] if version == "1.5.2" else ["gpt-6.2-sol", "gpt-6-luna"]
        ),
    )
    latest = {**PINNED, "pi_coding_agent": "1.7.0"}
    older = {"@earendil-works/pi-coding-agent": [(8783, "1.6.0")]}

    result = harness.check(PINNED, latest, "1.5.2", tmp_path, CATALOG, older)

    assert result["pending"] == []
    assert [u["harness"] for u in result["updates_needed"]] == ["pi_core"]
