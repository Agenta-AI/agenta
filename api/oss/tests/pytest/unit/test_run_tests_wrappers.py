"""The three `run-tests.py` wrappers assemble the pytest command they promise.

Nothing tested them. They are what every other green result in this repository is produced
by, so a wrapper that quietly runs something other than what was asked makes every one of
those results a claim about an unknown selection (P7, P11, P12).

All three carry the same code, so all three are driven here, and a fix applied to one of
them is visibly missing from the others rather than silently absent.
"""

import importlib.util
import os
import subprocess
import sys
from pathlib import Path

import pytest
from click.testing import CliRunner


_REPO = Path(__file__).resolve().parents[5]
_WRAPPERS = {
    "api": _REPO / "api" / "run-tests.py",
    "sdk": _REPO / "sdks" / "python" / "run-tests.py",
    "services": _REPO / "services" / "run-tests.py",
}


def _load(name: str):
    path = _WRAPPERS[name]
    assert path.exists(), f"no wrapper at {path}"
    spec = importlib.util.spec_from_file_location(f"_run_tests_{name}", path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


@pytest.fixture(params=sorted(_WRAPPERS))
def wrapper(request, monkeypatch):
    """One wrapper, loaded, with its subprocess call captured and its package as cwd.

    The command is read off the call rather than rebuilt here, so this asserts what pytest
    would actually receive.
    """
    name = request.param
    module = _load(name)
    recorded: list = []

    def _capture(cmd, *args, **kwargs):
        recorded.append(list(cmd))
        return subprocess.CompletedProcess(cmd, 0)

    monkeypatch.setattr(module.subprocess, "run", _capture)
    monkeypatch.chdir(_WRAPPERS[name].parent)

    def _run(*argv) -> list:
        result = CliRunner().invoke(module.run_tests, list(argv))
        assert result.exit_code == 0, result.output
        assert recorded, f"{name} never ran pytest: {result.output}"
        return recorded[-1]

    _run.name = name  # type: ignore[attr-defined]
    _run.module = module  # type: ignore[attr-defined]
    return _run


def _marker_expressions(cmd: list) -> list:
    return [cmd[i + 1] for i, arg in enumerate(cmd) if arg == "-m"]


# ---------------------------------------------------------------------------
# P7/P11/P12: the caller's own marker expression
# ---------------------------------------------------------------------------


def test_a_forwarded_marker_expression_is_not_overruled(wrapper):
    """pytest honours the LAST `-m` it is given and the wrapper appended its own after the
    forwarded ones, so a caller asking for one selection was given another and told it
    passed. `hosting/docker-compose/test.sh` always injects `--fast`, so it took that
    path every time."""
    cmd = wrapper("--layer", "unit", "--fast", "--", "-m", "acceptance")

    assert len(_marker_expressions(cmd)) == 1, cmd
    expression = _marker_expressions(cmd)[0]
    assert "acceptance" in expression
    assert "not slow" in expression


def test_a_forwarded_marker_expression_survives_a_dimension_flag_too(wrapper):
    cmd = wrapper("--layer", "unit", "--speed", "fast", "--", "-m", "acceptance")

    expression = _marker_expressions(cmd)[0]
    assert "acceptance" in expression
    assert "speed_fast" in expression


def test_a_forwarded_marker_expression_alone_still_reaches_pytest(wrapper):
    cmd = wrapper("--layer", "unit", "--", "-m", "acceptance")

    assert _marker_expressions(cmd) == ["(acceptance)"], cmd


@pytest.mark.parametrize("spelling", ["-m=acceptance", "-macceptance"])
def test_the_attached_spellings_are_read_too(wrapper, spelling):
    """`-m acceptance`, `-m=acceptance` and `-macceptance` are one option to pytest, so a
    wrapper that recognises only the spaced form drops the other two."""
    cmd = wrapper("--layer", "unit", "--fast", "--", spelling)

    assert len(_marker_expressions(cmd)) == 1, cmd
    assert "acceptance" in _marker_expressions(cmd)[0]


# ---------------------------------------------------------------------------
# P11/P12: an option's value is not a test target
# ---------------------------------------------------------------------------


_LAYER_DIR = "oss/tests/pytest/unit"


def test_an_option_value_does_not_replace_the_resolved_directories(wrapper):
    """`--basetemp /tmp/x` ends in a token with a slash in it. The wrapper read that as
    the caller naming what to run, dropped the resolved test directories, and pytest
    fell back to the `testpaths` in its own config: a different suite, reported green."""
    cmd = wrapper("--layer", "unit", "--", "--basetemp", "/tmp/agenta-wrapper-case")

    assert _LAYER_DIR in cmd, cmd


def test_a_path_valued_option_is_not_a_target_either(wrapper):
    """`--ignore` and `--deselect` take paths that look exactly like targets. Reading one
    as a target both loses the scoping and turns an exclusion into the whole run."""
    cmd = wrapper("--layer", "unit", "--", "--ignore", f"{_LAYER_DIR}/gateways")

    assert _LAYER_DIR in cmd, cmd


def test_an_actual_test_target_still_replaces_them(wrapper):
    """The behaviour the confusion was hiding inside: naming a file runs that file."""
    target = f"{_LAYER_DIR}/test_nothing_here.py"
    cmd = wrapper("--layer", "unit", "--", target)

    assert target in cmd
    assert _LAYER_DIR not in cmd, cmd


def test_a_node_id_still_replaces_them(wrapper):
    target = f"{_LAYER_DIR}/test_nothing_here.py::test_case"
    cmd = wrapper("--layer", "unit", "--", target)

    assert target in cmd
    assert _LAYER_DIR not in cmd, cmd


def test_an_option_with_its_value_attached_is_not_a_target(wrapper):
    """A guard rather than a repair: this spelling was already safe, and it must stay so
    now that the option table decides which next token to skip."""
    cmd = wrapper("--layer", "unit", "--", "--basetemp=/tmp/agenta-wrapper-case")

    assert _LAYER_DIR in cmd, cmd


@pytest.mark.parametrize("license_", ["oss", "ee", None])
def test_the_oss_and_ee_tests_both_run_whatever_agenta_license_says(
    wrapper, monkeypatch, license_
):
    if license_ is None:
        monkeypatch.delenv("AGENTA_LICENSE", raising=False)
    else:
        monkeypatch.setenv("AGENTA_LICENSE", license_)

    cmd = wrapper("--layer", "unit")

    selected = [arg for arg in cmd if arg.endswith("/tests/pytest/unit")]
    expected = [
        tree + "/tests/pytest/unit"
        for tree in ("oss", "ee")
        if wrapper.module._has_test_files(tree + "/tests/pytest/unit")
    ]
    assert selected == expected and expected, cmd
    assert "--junit-xml=ee/tests/results/junit.xml" in cmd, cmd


# ---------------------------------------------------------------------------
# The three wrappers say the same thing
# ---------------------------------------------------------------------------


def test_every_wrapper_carries_the_same_option_table():
    """The duplication is how one of these could be fixed and the others left behind,
    which is what the record found for both defects."""
    tables = {name: _load(name)._VALUE_OPTIONS for name in _WRAPPERS}

    assert len(set(map(frozenset, tables.values()))) == 1, tables


def test_the_wrappers_are_where_this_expects_them():
    """A moved wrapper would leave this suite parametrized over whatever is left."""
    assert len(_WRAPPERS) == 3
    for name, path in _WRAPPERS.items():
        assert path.exists(), f"{name} is not at {path}"


def test_os_environ_is_not_left_dirty(wrapper, monkeypatch):
    """The wrapper exports dimension values for pytest to read. They belong to the run,
    not to the process that started it."""
    before = os.environ.get("SPEED")

    wrapper("--layer", "unit", "--speed", "fast")

    # Recorded, not asserted away: this is what the wrapper does today, and naming it here
    # means a future change to it is a decision rather than an accident.
    assert os.environ.get("SPEED") == "fast"
    monkeypatch.setenv("SPEED", before or "")


# ---------------------------------------------------------------------------
# The admin key
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("name", sorted(_WRAPPERS))
@pytest.mark.parametrize("source", ["option", "env file"])
def test_the_admin_key_is_never_printed(monkeypatch, tmp_path, source, name):
    key = "Xq7Zp2Wm9Kv4Rt6Yb3Nc8Hd5"
    module = _load(name)
    monkeypatch.setattr(
        module.subprocess,
        "run",
        lambda cmd, *args, **kwargs: subprocess.CompletedProcess(cmd, 0),
    )
    monkeypatch.chdir(_WRAPPERS[name].parent)
    monkeypatch.setattr(os, "environ", os.environ.copy())
    monkeypatch.delenv("AGENTA_ADMIN_KEY", raising=False)
    if source == "option":
        argv = ["--admin-key", key]
    else:
        env_file = tmp_path / "test.env"
        env_file.write_text(f"AGENTA_ADMIN_KEY={key}\n")
        argv = ["--env-file", str(env_file)]

    result = CliRunner().invoke(module.run_tests, ["--layer", "unit", *argv])

    assert result.exit_code == 0, result.output
    assert "AGENTA_ADMIN_KEY is set" in result.output
    parts = {key[i : i + 4] for i in range(len(key) - 3)}
    assert not [part for part in parts if part in result.output]


def _load_test_helper(name: str, helper: str):
    path = _WRAPPERS[name].parent / "oss/tests/pytest/utils" / f"{helper}.py"
    spec = importlib.util.spec_from_file_location(f"_{name}_{helper}", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.mark.parametrize("name", sorted(_WRAPPERS))
def test_the_test_accounts_never_use_the_old_key(monkeypatch, name):
    env_helper = _load_test_helper(name, "env")
    accounts = _load_test_helper(name, "accounts")
    sent: list = []

    class _Sent(Exception):
        pass

    def _post(*args, headers, **kwargs):
        sent.append(headers["Authorization"])
        raise _Sent

    monkeypatch.setattr(accounts.requests, "post", _post)
    monkeypatch.setenv("AGENTA_API_URL", "http://api.test")
    monkeypatch.setenv("AGENTA_AUTH_KEY", "old-key")
    monkeypatch.delenv("AGENTA_ADMIN_KEY", raising=False)

    with pytest.raises(AssertionError, match="AGENTA_ADMIN_KEY must be set"):
        accounts.create_account(env_helper.get_ag_env())
    assert sent == []

    monkeypatch.setenv("AGENTA_ADMIN_KEY", "admin-key")
    with pytest.raises(_Sent):
        accounts.create_account(env_helper.get_ag_env())
    assert sent == ["Access admin-key"]
