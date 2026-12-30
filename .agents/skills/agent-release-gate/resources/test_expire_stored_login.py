# /// script
# requires-python = ">=3.10"
# dependencies = ["httpx>=0.27", "pytest>=8"]
# ///
"""The expiry step of the `refresh` journey reads a whole stored login. Its evidence must hold
the version and the expiry only.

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


def test_a_missing_row_is_named(monkeypatch):
    _, reason, _ = _expire(monkeypatch, code=1, err="no secret row with this id")
    assert reason.endswith("no secret row with this id")


if __name__ == "__main__":
    sys.exit(pytest.main([__file__, "-q"]))
