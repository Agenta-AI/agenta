"""`scan_possible_secrets`: one pattern per known credential format, advisory only."""

import time

import pytest

from oss.src.core.agent_templates.scanner import (
    POSSIBLE_SECRET_PATTERNS,
    scan_possible_secrets,
)

PATH = "ai.agenta/agents/seo/AGENTS.md"

# Every sample is assembled at run time so secret scanners (gitleaks) never see a
# key-shaped literal in this file; the values are fake.
SAMPLES = {
    "private_key": "-----BEGIN " + "RSA PRIVATE " + "KEY-----",
    "openai_api_key": "sk-" + "proj-" + "AbCdEfGh" * 4,
    "anthropic_api_key": "sk-" + "ant-" + "api03-" + "AbCdEfGh" * 3,
    "github_token": "gh" + "p_" + "a1B2" * 9,
    "slack_token": "xo" + "xb-" + "-".join(["1234567890", "0987654321", "AbCdEfGh"]),
    "aws_access_key": "AK" + "IA" + "IOSFODNN7" + "EXAMPLE",
    "google_api_key": "AI" + "za" + "B" * 35,
    "stripe_secret_key": "sk" + "_live_" + "4eC39HqL" * 3,
    "url_with_password": "postgres://"
    + "admin:"
    + "hunter2"
    + "@db.example.com:5432/app",
}


def test_every_pattern_has_a_sample():
    assert {code for code, _, _ in POSSIBLE_SECRET_PATTERNS} == set(SAMPLES)


@pytest.mark.parametrize("code", sorted(SAMPLES))
def test_each_pattern_matches_its_format(code):
    text = f"line one\nUse {SAMPLES[code]} here.\n"

    found = scan_possible_secrets(text, path=PATH)

    assert [(item.code, item.line, item.path) for item in found] == [(code, 2, PATH)]
    item = found[0]
    assert item.excerpt == SAMPLES[code][:6] + "****"
    assert SAMPLES[code] not in item.excerpt
    assert item.message.startswith("Looks like ")


def test_other_github_prefixes_and_fine_grained_tokens_match():
    for token in ("gho_", "ghs_", "ghu_"):
        assert scan_possible_secrets(token + "z" * 36, path=PATH)[0].code == (
            "github_token"
        )
    assert scan_possible_secrets("github_pat_" + "A" * 30, path=PATH)[0].code == (
        "github_token"
    )


def test_an_anthropic_key_is_not_also_an_openai_key():
    found = scan_possible_secrets(SAMPLES["anthropic_api_key"], path=PATH)

    assert [item.code for item in found] == ["anthropic_api_key"]


def test_one_entry_per_line_per_code():
    key = SAMPLES["openai_api_key"]

    found = scan_possible_secrets(f"{key} and {key}\n{key}", path=PATH)

    assert [(item.code, item.line) for item in found] == [
        ("openai_api_key", 1),
        ("openai_api_key", 2),
    ]


@pytest.mark.parametrize(
    "text",
    [
        "Mail alice@example.com or bob.smith+tag@acme.co.uk.",
        "Post to channel C01234ABCDE and user U0123ABCD.",
        "Visit https://docs.example.com/guide?x=1 or mailto:team@example.com.",
        "The task-runner key is skip-this-step and sk-short.",
    ],
)
def test_company_details_are_not_possible_secrets(text):
    assert scan_possible_secrets(text, path=PATH) == []


def test_the_path_is_kept_as_given():
    found = scan_possible_secrets(SAMPLES["aws_access_key"], path="files/AGENTS.md")

    assert found[0].path == "files/AGENTS.md"


def test_a_one_mebibyte_line_scans_in_linear_time():
    lines = [
        "y" * (1024 * 1024),
        "a://" * (256 * 1024),
        ("x" * 200 + ":") * 5000,
    ]
    for line in lines:
        started = time.monotonic()
        assert scan_possible_secrets(line, path=PATH) == []
        assert time.monotonic() - started < 2
