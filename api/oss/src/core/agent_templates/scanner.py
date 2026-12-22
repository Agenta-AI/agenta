"""Advisory checks for well-known credential formats in text an export would include.

A fixed, ordered list of patterns. A match never blocks an export and never changes the
text; it is shown to the person so they can remove a key they pasted by mistake. Company
details (emails, channel ids, names) are not secrets and are not matched.
"""

import re

from oss.src.core.agent_templates.dtos import AgentTemplateExportPossibleSecret

_EXCERPT_VISIBLE_CHARACTERS = 6

# (code, pattern, label). Each code reports at most one match per line, and the OpenAI
# pattern refuses the Anthropic prefix so one key never counts twice. Every pattern starts
# with a literal or a word start and uses possessive runs, so a 1 MiB line scans in linear
# time.
POSSIBLE_SECRET_PATTERNS: tuple[tuple[str, re.Pattern[str], str], ...] = (
    (
        "private_key",
        re.compile(r"-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----"),
        "a private key",
    ),
    (
        "openai_api_key",
        re.compile(r"(?<![A-Za-z0-9_-])sk-(?!ant-)(?:proj-)?[A-Za-z0-9_-]{20,}"),
        "an OpenAI API key",
    ),
    (
        "anthropic_api_key",
        re.compile(r"(?<![A-Za-z0-9_-])sk-ant-[A-Za-z0-9_-]{20,}"),
        "an Anthropic API key",
    ),
    (
        "github_token",
        re.compile(
            r"(?<![A-Za-z0-9_])(?:gh[opsu]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})"
        ),
        "a GitHub token",
    ),
    (
        "slack_token",
        re.compile(r"(?<![A-Za-z0-9-])(?:xox[abp]|xapp)-[A-Za-z0-9-]{10,}"),
        "a Slack token",
    ),
    (
        "aws_access_key",
        re.compile(r"(?<![A-Z0-9])(?:AKIA|ASIA)[A-Z0-9]{16}(?![A-Z0-9])"),
        "an AWS access key ID",
    ),
    (
        "google_api_key",
        re.compile(r"(?<![A-Za-z0-9_-])AIza[0-9A-Za-z_-]{35}(?![0-9A-Za-z_-])"),
        "a Google API key",
    ),
    (
        "stripe_secret_key",
        re.compile(r"(?<![A-Za-z0-9_])(?:sk|rk)_live_[0-9A-Za-z]{16,}"),
        "a Stripe secret key",
    ),
    (
        "url_with_password",
        re.compile(
            r"(?<![A-Za-z0-9+.-])[A-Za-z][A-Za-z0-9+.-]*+://[^\s:/@]++:[^\s/@]++@[^\s/@]++"
        ),
        "a URL with a password",
    ),
)


def _mask(value: str) -> str:
    return value[:_EXCERPT_VISIBLE_CHARACTERS] + "****"


def scan_possible_secrets(
    text: str, *, path: str, max_matches: int | None = None
) -> list[AgentTemplateExportPossibleSecret]:
    """Every line of `text` that holds a known credential format, once per pattern.

    `path` is the package-relative path the text will have in the package. With
    `max_matches`, the scan stops as soon as it holds that many matches."""
    matches: list[AgentTemplateExportPossibleSecret] = []
    if max_matches is not None and max_matches <= 0:
        return matches
    for number, line in enumerate(text.splitlines(), start=1):
        for code, pattern, label in POSSIBLE_SECRET_PATTERNS:
            found = pattern.search(line)
            if found is None:
                continue
            matches.append(
                AgentTemplateExportPossibleSecret(
                    code=code,
                    path=path,
                    line=number,
                    excerpt=_mask(found.group(0)),
                    message=f"Looks like {label}.",
                )
            )
            if max_matches is not None and len(matches) >= max_matches:
                return matches
    return matches
