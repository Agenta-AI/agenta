# /// script
# requires-python = ">=3.10"
# dependencies = ["httpx>=0.27", "pytest>=8"]
# ///
"""Two steps of the subscription journeys read a whole login. Their evidence must hold no part
of it.

    uv run test_expire_stored_login.py
"""

from __future__ import annotations

import json
import subprocess
import sys

import pytest

import qa_product

TOKEN = "synthetic-login-token-0123456789"


def _expire(monkeypatch, *, code=0, out="", err=""):
    monkeypatch.setattr(qa_product, "SUBSCRIPTION_EXPIRE_CMD", "")
    monkeypatch.setattr(qa_product, "SUBSCRIPTION_API_CONTAINER", "api")
    monkeypatch.setattr(
        qa_product.subprocess,
        "run",
        lambda argv, **_: subprocess.CompletedProcess(argv, code, out, err),
    )
    ok, reason, steps = qa_product._expire_stored_login("secret-id")
    assert TOKEN not in json.dumps([reason, steps])
    return ok, reason, steps


def test_only_the_version_and_the_expiry_are_kept(monkeypatch):
    out = f"login {TOKEN}\nexpired 4 1798632951000\nexpired {TOKEN}\n"
    ok, _, steps = _expire(monkeypatch, out=out, err=f"warning {TOKEN}")
    assert ok
    assert steps["expire_stored"] == {"rc": 0, "row": "expired 4 1798632951000"}


@pytest.mark.parametrize("code", [0, 1])
def test_a_failure_gives_only_the_type_of_the_error(monkeypatch, code):
    err = f"Traceback\n  access='{TOKEN}'\nValueError: cannot read {TOKEN}"
    ok, reason, _ = _expire(monkeypatch, code=code, out=TOKEN, err=err)
    assert not ok
    assert reason == "the stored-login update failed: ValueError"


@pytest.mark.parametrize("line", ["{} is not valid", "{}: not valid", "{}"])
def test_an_error_line_without_a_type_is_left_out(monkeypatch, line):
    _, reason, _ = _expire(monkeypatch, code=1, err=line.format(TOKEN))
    assert reason.endswith("exit code 1")


def test_the_output_of_the_hook_is_left_out(monkeypatch):
    monkeypatch.setattr(
        qa_product, "SUBSCRIPTION_EXPIRE_CMD", f"echo {TOKEN}; echo {TOKEN} >&2"
    )
    ok, reason, steps = qa_product._expire_stored_login("secret-id")
    assert ok and steps == {"expire_hook": {"rc": 0}}
    assert TOKEN not in reason


def test_a_hook_that_times_out_is_not_quoted(monkeypatch):
    def times_out(cmd, **_):
        raise subprocess.TimeoutExpired(cmd, 180)

    monkeypatch.setattr(qa_product, "SUBSCRIPTION_EXPIRE_CMD", f"expire {TOKEN}")
    monkeypatch.setattr(qa_product.subprocess, "run", times_out)
    assert qa_product._expire_stored_login("secret-id") == (
        False,
        "the expire hook timed out",
        {},
    )


def test_a_runner_copy_that_does_not_parse_is_not_quoted(monkeypatch):
    err = f'undefined:1\n{{"access": "{TOKEN}\nSyntaxError: Unterminated string'
    monkeypatch.setattr(qa_product, "_docker", lambda *_: (1, "", err))
    assert qa_product._break_local_login("auth.json", "expire") == (
        False,
        "exit code 1",
    )


def test_a_missing_row_is_named(monkeypatch):
    _, reason, _ = _expire(monkeypatch, code=1, err="no secret row with this id")
    assert reason.endswith("no secret row with this id")


if __name__ == "__main__":
    sys.exit(pytest.main([__file__, "-q"]))
