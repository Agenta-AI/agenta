"""A platform process refuses to start when evaluator code would run outside a sandbox and
the operator turned AGENTA_UNSANDBOXED_CODE_ALLOWED off. Unset means allowed."""

import pytest

from agenta.sdk.engines.running.runners import registry
from agenta.sdk.engines.running.runners.registry import (
    require_sandboxed_code_runner,
)

_NAMES = (
    "AGENTA_SERVICES_CODE_SANDBOX_RUNNER",
    "AGENTA_SERVICES_SANDBOX_RUNNER",
    "AGENTA_UNSANDBOXED_CODE_ALLOWED",
)


@pytest.fixture(autouse=True)
def _clean_env(monkeypatch):
    for name in _NAMES:
        monkeypatch.delenv(name, raising=False)


@pytest.fixture
def _sandbox_required(monkeypatch):
    monkeypatch.setenv("AGENTA_UNSANDBOXED_CODE_ALLOWED", "false")


@pytest.mark.parametrize("runner", [None, "local", "restricted"])
def test_an_install_without_the_setting_keeps_starting(monkeypatch, runner):
    """The default: an env file that predates the setting keeps its in-process runner."""
    if runner is not None:
        monkeypatch.setenv("AGENTA_SERVICES_CODE_SANDBOX_RUNNER", runner)
    require_sandboxed_code_runner()


def test_an_empty_setting_counts_as_unset(monkeypatch):
    monkeypatch.setenv("AGENTA_UNSANDBOXED_CODE_ALLOWED", "")
    require_sandboxed_code_runner()


@pytest.mark.usefixtures("_sandbox_required")
def test_unset_runner_is_local_and_refused():
    with pytest.raises(RuntimeError, match="AGENTA_UNSANDBOXED_CODE_ALLOWED"):
        require_sandboxed_code_runner()


@pytest.mark.usefixtures("_sandbox_required")
@pytest.mark.parametrize("runner", ["local", "restricted", "LOCAL", "Restricted"])
def test_in_process_runners_are_refused(monkeypatch, runner):
    monkeypatch.setenv("AGENTA_SERVICES_CODE_SANDBOX_RUNNER", runner)
    with pytest.raises(RuntimeError, match="does not run evaluator code in a sandbox"):
        require_sandboxed_code_runner()


@pytest.mark.usefixtures("_sandbox_required")
def test_the_old_selector_name_is_checked_too(monkeypatch):
    monkeypatch.setenv("AGENTA_SERVICES_SANDBOX_RUNNER", "restricted")
    with pytest.raises(RuntimeError):
        require_sandboxed_code_runner()


@pytest.mark.usefixtures("_sandbox_required")
def test_daytona_starts(monkeypatch):
    monkeypatch.setenv("AGENTA_SERVICES_CODE_SANDBOX_RUNNER", "daytona")
    require_sandboxed_code_runner()


@pytest.mark.parametrize("runner", ["local", "restricted"])
@pytest.mark.parametrize("value", ["true", "TRUE", "1", "yes", "on"])
def test_a_true_value_allows_an_in_process_runner(monkeypatch, runner, value):
    monkeypatch.setenv("AGENTA_SERVICES_CODE_SANDBOX_RUNNER", runner)
    monkeypatch.setenv("AGENTA_UNSANDBOXED_CODE_ALLOWED", value)
    require_sandboxed_code_runner()


@pytest.mark.usefixtures("_sandbox_required")
def test_an_unknown_runner_is_refused_too(monkeypatch):
    monkeypatch.setenv("AGENTA_SERVICES_CODE_SANDBOX_RUNNER", "some-new-runner")
    with pytest.raises(RuntimeError):
        require_sandboxed_code_runner()


@pytest.mark.parametrize(
    "value",
    [
        "false",
        "FALSE",
        "0",
        "no",
        "off",
        "maybe",
        "enabled",
        # The value is not trimmed: the API, this check and the runner read these the same.
        " ",
        "  ",
        " false ",
        " true ",
        "true\n",
        "\ttrue",
        "\ufefftrue",
        "true\u001f",
        "true\u0085",
        '"true"',
    ],
)
def test_any_set_value_that_is_not_true_refuses(monkeypatch, value):
    """A typo must not allow: only unset, empty or a true value allows."""
    monkeypatch.setenv("AGENTA_SERVICES_CODE_SANDBOX_RUNNER", "local")
    monkeypatch.setenv("AGENTA_UNSANDBOXED_CODE_ALLOWED", value)
    with pytest.raises(RuntimeError):
        require_sandboxed_code_runner()


def test_the_refusal_is_logged_with_the_component_and_the_value(monkeypatch):
    records = []
    monkeypatch.setattr(
        registry.log, "error", lambda message, **fields: records.append(fields)
    )
    monkeypatch.setenv("AGENTA_SERVICES_CODE_SANDBOX_RUNNER", "restricted")
    monkeypatch.setenv("AGENTA_UNSANDBOXED_CODE_ALLOWED", "false")
    with pytest.raises(RuntimeError):
        require_sandboxed_code_runner()
    assert records == [
        {
            "component": "services",
            "setting": "AGENTA_SERVICES_CODE_SANDBOX_RUNNER",
            "value": "restricted",
        }
    ]
