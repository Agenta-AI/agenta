# /// script
# requires-python = ">=3.10"
# dependencies = ["httpx>=0.27"]
# ///
"""Product-path QA driver for the agent release gate.

Drives the SAME endpoint the playground drives (`/services/agent/v0/invoke`), with the same
headers and the same in-band approval protocol the browser uses. Asserts on the wire (SSE frame
types), never on model prose. Where the model must prove something in text, an unguessable
constant is baked into a tool's return value, so a matching reply PROVES the tool ran.

  uv run qa_product.py --cell C3                 # one cell
  uv run qa_product.py --all                     # every cell
  uv run qa_product.py --cell C3 --only approve  # one journey

Credentials come from the environment (AGENTA_BASE, AGENTA_PROJECT_ID, AGENTA_API_KEY), falling
back to --env-file. Results land in ./qa-gate-runs/<timestamp>/ (override with AGENTA_QA_RUNS_DIR)
as JSON + a markdown table.
"""

from __future__ import annotations

import argparse
import concurrent.futures as cf
import json
import os
import pathlib
import re
import subprocess
import threading
import time
import uuid

import httpx

from path_triggers import changed_paths, mandatory_cells, mandatory_journeys

HERE = pathlib.Path(__file__).resolve().parent
# Results land in the CURRENT working directory, never inside the skill, so repeated runs do not
# accumulate in the tree. Override with AGENTA_QA_RUNS_DIR (absolute or relative to the CWD).
RUNS = pathlib.Path(os.environ.get("AGENTA_QA_RUNS_DIR", "qa-gate-runs")).resolve()

# Credentials: read from the environment FIRST, then fall back to an env file. The env vars are
# AGENTA_BASE (deployment origin), AGENTA_PROJECT_ID, and AGENTA_API_KEY — the same three the
# playground needs. This keeps the gate deployment-agnostic: point it at any stack by exporting
# three vars. The file fallback (default below, overridable with --env-file) is only for backward
# compatibility with the original bighetzner QA setup.
REQUIRED_CREDS = ("AGENTA_BASE", "AGENTA_PROJECT_ID", "AGENTA_API_KEY")
DEFAULT_ENV_FILE = pathlib.Path.home() / ".agenta-bighetzner.env"

# Resolved by resolve_credentials() before any journey runs. Left empty so that --help and other
# no-network entry points work with no credentials present at all.
BASE = ""
PROJECT = ""
KEY = ""


def _read_env_file(path: pathlib.Path) -> dict:
    values: dict = {}
    path = pathlib.Path(path).expanduser()
    if not path.exists():
        return values
    for line in path.read_text().splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            k, v = line.split("=", 1)
            values[k.strip()] = v.strip()
    return values


def resolve_credentials(env_file: str | pathlib.Path | None = None) -> None:
    """Populate BASE/PROJECT/KEY. Environment variables win; the env file only fills what the
    environment did not set. Raises SystemExit with a clear, specific message naming exactly which
    credentials are missing so a first-time runner knows what to set."""
    global BASE, PROJECT, KEY
    file_values = _read_env_file(env_file or DEFAULT_ENV_FILE)
    resolved: dict = {}
    missing: list = []
    for name in REQUIRED_CREDS:
        value = os.environ.get(name) or file_values.get(name)
        if value:
            resolved[name] = value
        else:
            missing.append(name)
    if missing:
        raise SystemExit(
            "Missing credentials: "
            + ", ".join(missing)
            + ".\nSet them as environment variables, e.g.\n"
            "  export AGENTA_BASE=https://your-stack.example.com\n"
            "  export AGENTA_PROJECT_ID=...\n"
            "  export AGENTA_API_KEY=...\n"
            f"or pass --env-file <path> to a file with those lines "
            f"(default: {DEFAULT_ENV_FILE})."
        )
    BASE = resolved["AGENTA_BASE"]
    PROJECT = resolved["AGENTA_PROJECT_ID"]
    KEY = resolved["AGENTA_API_KEY"]


# A public, no-auth, HTTPS Streamable-HTTP MCP server used by the `mcp` journey. DeepWiki is a
# well-known free reference server (tools: read_wiki_structure / read_wiki_contents / ask_question).
# Override with --mcp-url to point at any other public server. The runner/SDK both reject non-https
# and private/loopback hosts (SSRF guard), so a LOCAL server is NOT reachable from the deployment —
# it must be a public HTTPS URL. The journey registers it as a project MCP connection first, since
# the gateway, not the harness, dials it (LESSONS.md section 15).
DEFAULT_MCP_URL = "https://mcp.deepwiki.com/mcp"
MCP_URL = DEFAULT_MCP_URL

# The hosted-subscription cells (H1, H2). The slug names the connection in the project's vault.
# The rest are OPERATOR ACCESS, in the same spirit as --cold2-replace-cmd: the gate must be able
# to force a refresh and to break one sandbox's copy of a login, and neither is reachable through
# the product's own API by design. Every journey that needs one SKIPs, naming it, when it is
# absent.
#
# The stored login is expired one of two ways. Give the driver the stack (--db-container plus
# --stack-env, which names the file holding AGENTA_CRYPT_KEY) and it runs the pgcrypto update
# itself; give it --subscription-expire-cmd instead and it runs that hook, for a deployment whose
# database the driver cannot reach.
SUBSCRIPTION_SLUG = "chatgpt"
RUNNER_CONTAINER = ""
SUBSCRIPTION_EXPIRE_CMD = ""
SUBSCRIPTION_DB_CONTAINER = ""
SUBSCRIPTION_DB_NAME = "agenta_ee_core"
SUBSCRIPTION_DB_USER = "username"
SUBSCRIPTION_STACK_ENV = ""
SUBSCRIPTION_REDIS_CONTAINER = ""
# The API caches its vault read for 5 minutes, so a turn sent right after the expiry is served
# the copy from BEFORE it: the harness sees a valid token, nothing refreshes, and the journey
# measures the cache instead of the product. The built-in expire clears that cache when
# --redis-container is set, and the wait below then only covers the runner's own poll. Without a
# cache clear, raise the wait past the deployment's cache TTL or the journey reports a FAIL that
# is really the cache.
SUBSCRIPTION_CACHE_WAIT = 60.0


# The stable reason a turn carries when `invoke` abandoned its stream at the deadline. One
# spelling, so a result file and an assertion cannot drift apart.
HUNG_AT_DEADLINE = "abandoned by the client at its absolute deadline"

# HTTPX needs a POSITIVE timeout, so this is the smallest value worth handing it. It is a floor,
# never a grant: an operation with less than this left is not started at all, because starting one
# would hand out time the turn does not have. Measured cost of getting this wrong: a turn with 5ms
# remaining came back 50ms late.
DEADLINE_FLOOR_SECONDS = 0.05

# Anything key-shaped, masked before it reaches stdout or a result file. The gate writes results
# to disk and commits them as evidence, and an error body from a provider can quote the credential
# it refused. The hosted cells handle ChatGPT logins, whose access and refresh tokens are JWTs.
# Keep the shape visible (the prefix) and drop the value.
_SECRET_PATTERNS = (
    re.compile(r"\bsk-[A-Za-z0-9_-]{8,}"),
    re.compile(r"\bdtn_[A-Za-z0-9_]{8,}"),
    re.compile(r"\b(ApiKey|Bearer)\s+[A-Za-z0-9._-]{8,}"),
    re.compile(r"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}"),
)


def redact(text: object) -> str:
    """Mask key-shaped runs and the gate's own API key. No truncation, so it is safe to apply to
    anything."""
    out = str(text or "")
    if KEY:
        out = out.replace(KEY, "<redacted>")
    out = _SECRET_PATTERNS[0].sub("sk-<redacted>", out)
    out = _SECRET_PATTERNS[1].sub("dtn_<redacted>", out)
    out = _SECRET_PATTERNS[2].sub(lambda m: f"{m.group(1)} <redacted>", out)
    out = _SECRET_PATTERNS[3].sub("eyJ<redacted>", out)
    return out


def sanitize(text: object, limit: int = 300) -> str:
    """`redact`, then truncate. For a field a journey is about to put in its own evidence."""
    return redact(text)[:limit]


def redact_tree(value):
    """Every string in a nested result, redacted, right before it is written to disk.

    Journeys redact the fields they build themselves, but they also embed whole `Turn.summary()`
    blobs, and a provider's error body can quote the credential it refused ANYWHERE in one. The
    results file is committed as release evidence, so the last thing that touches it is a walk
    over the entire object. One boundary, one guarantee.
    """
    if isinstance(value, str):
        return redact(value)
    if isinstance(value, dict):
        return {k: redact_tree(v) for k, v in value.items()}
    if isinstance(value, list):
        return [redact_tree(v) for v in value]
    if isinstance(value, tuple):
        return [redact_tree(v) for v in value]
    return value


def api_call(
    method: str,
    path: str,
    timeout: float = 60.0,
    params: dict | None = None,
    **kwargs,
) -> httpx.Response:
    """One REST call to the /api surface (the routes the playground UI drives for config/commits),
    NOT the SSE /services/agent/v0/invoke turn endpoint. Auth is the same ApiKey header, and
    project_id rides the query string (never the body), exactly like the browser. `params` merges
    extra query args on top of project_id (the mounts and turns routes take their filters there)."""
    return httpx.request(
        method,
        f"{BASE}/api{path}",
        params={"project_id": PROJECT, **(params or {})},
        headers={"Authorization": f"ApiKey {KEY}", "Content-Type": "application/json"},
        timeout=timeout,
        **kwargs,
    )


# ---------------------------------------------------------------------------
# Cells: harness x sandbox (core) + provider/auth sub-matrix (Pi only).
# ---------------------------------------------------------------------------
CELLS = {
    # Claude: use the `sonnet` alias — a full model id is dropped to the default on the
    # Claude ACP path (QA finding F-007).
    "C1": {
        "harness": "claude",
        "sandbox": "local",
        "model": "sonnet",
        "provider": "anthropic",
        # SUBSCRIPTION (OAuth), not the vault key: the project's Anthropic key is out of credit,
        # and "Use subscription" is what the playground defaults to anyway.
        "connection": {"mode": "self_managed", "slug": None},
    },
    "C2": {
        "harness": "claude",
        "sandbox": "daytona",
        "model": "sonnet",
        "provider": "anthropic",
        # VAULT KEY (mode "agenta"), NOT subscription: Daytona rejects runtime-provided
        # (subscription) auth by design — "Use a managed API key … or run this harness on the
        # local sandbox." C2 therefore genuinely needs a funded Anthropic key in the vault.
        "connection": {"mode": "agenta", "slug": None},
    },
    "C3": {
        "harness": "pi_core",
        "sandbox": "local",
        "model": "gpt-5.6-luna",
        "provider": "openai",
    },
    "C4": {
        "harness": "pi_core",
        "sandbox": "daytona",
        "model": "gpt-5.6-luna",
        "provider": "openai",
    },
    # Provider sub-matrix: an auth question, not a sandbox question — Pi + local only.
    "P1": {
        "harness": "pi_core",
        "sandbox": "local",
        "model": "openrouter/deepseek/deepseek-v4-flash",
        "provider": "openrouter",
    },
    # S1: PI on a ChatGPT/Codex SUBSCRIPTION provider — the `pi_core` harness with provider
    # `openai-codex` (a first-class subscription provider slug, distinct from the vault-key
    # `openai` provider; see sdks/python/agenta/sdk/agents/capabilities.py
    # PI_SUBSCRIPTION_PROVIDERS). Auth comes from the subscription sidecar's ChatGPT/Codex OAuth
    # login (~/.pi/agent/auth.json), never a vault key, so `self_managed` + slug None is the whole
    # connection.
    #
    # NOT the codex-harness subscription path: this cell never loads codex-acp, never assembles a
    # <cwd>/.codex home, and never touches `symlinkCodexSubscriptionAuthFile`. "Codex harness +
    # your own login" is cell S2. The old label on this cell read "the Codex subscription path",
    # which is how a supported product configuration ended up with zero gate coverage until
    # #5692 (see docs/design/codex-harness/reports/durable-cwd-entries-lesson.md).
    "S1": {
        "harness": "pi_core",
        "sandbox": "local",
        "model": "gpt-5.6-luna",
        "provider": "openai-codex",
        "connection": {"mode": "self_managed", "slug": None},
    },
    # X1: the CODEX harness on the local sandbox with a MANAGED vault key (mode "agenta", slug
    # None -> the project's default OpenAI provider_key). Mirrors C3 (Pi local managed) but on the
    # codex harness: managed auth is FILE-FREE (D-002 final ruling) — the SDK renders a custom
    # model provider with env_key=OPENAI_API_KEY into <cwd>/.codex/config.toml and codex reads the
    # key from the daemon env at request time (no auth.json). gpt-5.6-luna is the cheapest curated
    # codex model (D-006). The local
    # runner pins codex-acp 1.1.7 (D-005), so the model list stays stable. The `tool` journey
    # exercises the runner-side gate; `approve`/`deny` ride the runner-side pause seam (D-008), not a
    # codex-native ACP gate. Subscription codex is local-only (not a managed-key cell); Daytona codex
    # is managed-only and verified outside the gate (M5) — the gate's product-path connection setup
    # is already exercised here on local.
    "X1": {
        "harness": "codex",
        "sandbox": "local",
        "model": "gpt-5.6-luna",
        "provider": "openai",
    },
    # X2: the CODEX harness on DAYTONA with a managed vault key. Daytona rejects subscription
    # auth by design, so managed is the only codex cell a cloud sandbox can have. It is the only
    # codex cell on a remote sandbox, so the continuity tiers (`park`, `cold2`) see codex rebuild
    # a Daytona session as well as a local one. Verified out of band during the v0.108.0
    # release run (a one-off staging probe); promoted into the gate here.
    "X2": {
        "harness": "codex",
        "sandbox": "daytona",
        "model": "gpt-5.6-luna",
        "provider": "openai",
    },
    # S2: the genuine CODEX SUBSCRIPTION cell — the codex harness with `self_managed`
    # (-> credentialMode=runtime_provided), authenticating from the operator's mounted
    # ChatGPT/Codex login. Local-only: Daytona rejects runtime_provided auth
    # (DAYTONA_SUBSCRIPTION_UNSUPPORTED_MESSAGE), and the login is a host mount.
    #
    # This is the ONLY cell that exercises the subscription-specific file assembly:
    # `configureCodexHome` points CODEX_HOME at the runner-owned <cwd>/.codex and
    # `symlinkCodexSubscriptionAuthFile` links <cwd>/.codex/auth.json -> the mounted login. That
    # link lives INSIDE the durable working directory, so it is the one credential path an
    # object-store round trip can destroy — the #5692 failure. Needs the subscription sidecar:
    # the runner must have the login bind-mounted read-write with CODEX_HOME naming it, or every
    # journey fails with `runtime_provided local run requires a mounted subscription`.
    "S2": {
        "harness": "codex",
        "sandbox": "local",
        "model": "gpt-5.6-luna",
        "provider": "openai",
        "connection": {"mode": "self_managed", "slug": None},
    },
    # H1/H2: the HOSTED subscription connection — the user's own ChatGPT subscription, signed in
    # ONCE through the product and stored in the project's vault, then delivered to whichever
    # sandbox runs the turn. `self_managed` + a SLUG is what separates it from S1/S2: those two
    # read a login the OPERATOR mounted into the runner container, so they only ever prove the
    # self-hosted case and can never see the store, the delivery, the refresh push-back, or the
    # per-project isolation. Nothing in the fixed matrix covers a credential that the PRODUCT
    # owns and rewrites while a turn is running.
    #
    # Both cells need a connected subscription in the target project (login_state `ready`); the
    # driver resolves it once and SKIPs the whole cell, with the reason, when it is absent.
    # Set the slug with --subscription-slug (default `chatgpt`).
    "H1": {
        "harness": "pi_core",
        "sandbox": "local",
        # The connection advertises several models, but a ChatGPT subscription does NOT accept
        # all of them through this path: `gpt-5.5`, `gpt-5.4`, `gpt-5.4-mini` and
        # `gpt-5.3-codex-spark` are refused with "not supported when using Codex with a ChatGPT
        # account". Pin a model the
        # subscription really serves; a cheaper-looking id from the same list is not
        # interchangeable.
        "model": "gpt-5.6-luna",
        # `openai-codex`, not `openai`: the subscription provider slug Pi authenticates against.
        # The vault-key `openai` provider is a different code path (cell C3).
        "provider": "openai-codex",
        "connection": {
            "mode": "self_managed",
            "slug": None,
        },  # slug from --subscription-slug
        "subscription": True,
    },
    # H2: the same connection on a REMOTE sandbox. The delivery is a different mechanism there —
    # the login is written to the sandbox VM's own disk and the refreshed copy is read back by a
    # poll rather than a file watch — so a local pass says nothing about it. This is also the
    # only hosted cell where the sandbox, not the runner, holds the credential.
    "H2": {
        "harness": "pi_core",
        "sandbox": "daytona",
        "model": "gpt-5.6-luna",
        "provider": "openai-codex",
        "connection": {"mode": "self_managed", "slug": None},
        "subscription": True,
    },
    # P2 (OpenRouter as a CUSTOM OpenAI-compatible provider) needs a `custom_provider` secret in
    # the vault; `connection.slug` points at it. Set --custom-slug to run it.
    "P2": {
        "harness": "pi_core",
        "sandbox": "local",
        "model": "deepseek/deepseek-v4-flash",
        # Provider MUST be None for a named custom connection since v0.107.x: an explicit
        # request provider always wins in the resolver, and only a provider-LESS custom
        # normalizes to the `openai` family that the harness pair check accepts
        # (sdks/python/agenta/sdk/agents/platform/connections.py, resolved-provider rule).
        # The old placeholder "custom" now fails the post-resolve pair check outright.
        "provider": None,
        "credential_kind": "custom_provider",
        # Mode MUST be `agenta`, not `self_managed`: the slug names a vault connection, and
        # `self_managed` injects nothing, so the API rejects the pair outright (Connection
        # validator, sdks/python/agenta/sdk/agents/connections/models.py).
        "connection": {
            "mode": "agenta",
            "slug": None,
        },  # slug filled from --custom-slug
    },
    # P2b: P2 with `provider` SET, which is the shape the playground actually saves for a named
    # custom connection. It exists because P2 pins `provider: None` and therefore cannot see the
    # bug that shape triggers: `Connection.selected_model_id` only strips the `<name>/custom/`
    # namespace when `to_model_string()` equals a stored `model_keys` entry, and a set provider
    # prefixes that string, so the namespaced id is forwarded to the provider verbatim and comes
    # back 403. Every custom connection picked in the playground hits this, not just seeded ones.
    "P2b": {
        "harness": "pi_core",
        "sandbox": "local",
        "model": "deepseek/deepseek-v4-flash",
        "provider": "openai",
        "credential_kind": "custom_provider",
        "connection": {
            "mode": "agenta",
            "slug": None,
        },  # slug filled from --custom-slug
    },
    # P3: the same custom OpenAI-compatible provider as P2, but on DAYTONA. It exists because
    # v0.108.1 validates a credentialed connection's endpoint far more strictly on a remote
    # sandbox than it used to: the host must be plain HTTPS on the default port with a real
    # fully-qualified name, since that host is what the credential's Daytona Secret is pinned to
    # (exactSecretHost, daytona-secret-plan.ts). A self-hosted proxy on a non-default port — an
    # ordinary setup — is now refused outright where it worked in v0.108.0.
    #
    # P2 is local-only, and a local sandbox never builds a secret plan, so nothing in the gate
    # could see that rejection. This cell is the one that can: if the deployment's custom endpoint
    # carries a port or a non-public hostname, `chat` fails here immediately with the validator's
    # message, which is exactly the signal a self-hoster would hit.
    "P3": {
        "harness": "pi_core",
        "sandbox": "daytona",
        "model": "deepseek/deepseek-v4-flash",
        "provider": None,
        "credential_kind": "custom_provider",
        "connection": {
            "mode": "agenta",
            "slug": None,
        },  # slug filled from --custom-slug
    },
}

# NOTE: `code` tools are NOT usable on the product path — the sidecar rejects them
# ("Code tools are not supported by the sidecar.", services/runner/src/tools/code.ts). They only
# work against the in-process service, which is what the OLD qa driver (run_matrix.py) targets.
# The product's real tool surface is the harness built-ins (bash/read/write/...), `gateway`
# (Composio) and `mcp`. Built-ins are always active and are never listed in `tools`, so we prove
# tool execution with bash echoing an unguessable token and no tool configuration at all.

# The token MUST NOT be derivable from the prompt. An early version of this used
# `echo "QA-BASH-$((6*7+1))"` — and the model simply computed 43 and reported it WITHOUT running
# bash, so a DENIED tool call still produced a "passing" reply. The wire said denied; the prose
# lied. Lesson, and the rule for this whole driver: assert on FRAMES, and only ever use a token
# the model cannot compute. The sandbox hostname is random per sandbox.
BASH_PROMPT = (
    'Use the bash tool to run exactly: echo "QA-BASH-$(hostname)-$(uname -m)" '
    "and reply with only its stdout."
)
# The hostname shape depends on where the sandbox runs: a Docker container id is hex, but a
# Kubernetes pod name carries letters beyond hex and dashes ("agenta-runner-7bccbff75-g9lmw").
# An older hex-only pattern failed the journey on every Kubernetes stage even though the tool
# had run and its output reached the reply. Accept any hostname, and keep the minimum length,
# which is what stops a model from passing with a short value it invented instead of running
# the tool.
BASH_TOKEN_RE = re.compile(r"QA-BASH-[A-Za-z0-9][A-Za-z0-9.-]{5,}-\w+")

# Extraction from the tool's OWN output runs the match on to the end of the token, because
# `\w` stops at a dot and would hand back a truncated value for an architecture like
# "x86_64.v2". The reply would then only have to carry that shorter string. The pattern above
# stays unanchored and is what scans REPLY prose, where the deny journey has to find a
# fabricated token wherever the model put it.
BASH_TOKEN_FULL_RE = re.compile(BASH_TOKEN_RE.pattern + r"[A-Za-z0-9._-]*")


def reply_carries_token(reply: str, token: str) -> bool:
    """Does ``reply`` carry exactly ``token``, and not a longer run of token characters?

    A plain ``in`` test also accepts the token with more hostname or architecture characters
    glued to it, so a mangled value would pass. Boundaries reject that. The boundary classes
    leave punctuation out on purpose: a reply that ends the sentence with a full stop, or wraps
    the token in backticks, is still reporting the right value.
    """
    return (
        re.search(
            # A dot is rejected only when another hostname label follows it, so `token.extra`
            # fails while a reply that ends the sentence with `token.` still passes. The
            # pattern is built from re.escape(token), so it carries no user-supplied syntax.
            rf"(?<![A-Za-z0-9_-]){re.escape(token)}(?![A-Za-z0-9_-]|\.(?=[A-Za-z0-9]))",
            reply,
        )
        is not None
    )


def bash_token_from_output(t: "Turn", tool_call_id: str) -> str | None:
    """The QA-BASH token as the SHELL printed it, read off THIS call's output frame.

    A token found only in the reply proves nothing on its own: the model writes the reply, so it
    can write a plausible token without running anything. That is the failure this journey was
    built around. Reading the token off the tool's own output and then requiring the REPLY to
    carry that exact string ties the two together, so a fabricated value cannot pass however
    well shaped it is.

    Scoped to one ``toolCallId`` on purpose. A turn often carries several calls, and scanning
    all of them would accept a token another tool happened to print while the bash call
    produced none.
    """
    if t.tool_outcomes.get(tool_call_id) != "available":
        return None
    payload = t.tool_payloads.get(tool_call_id)
    if not isinstance(payload, dict):
        return None
    output = payload.get("output")
    if output is None:
        return None
    text = output if isinstance(output, str) else json.dumps(output, default=str)
    found = BASH_TOKEN_FULL_RE.search(text)
    return found.group(0) if found else None


# For the APPROVAL journeys the command must MUTATE. Claude Code classifies bash commands and
# auto-approves read-only ones (a bare `echo`) no matter what the permission policy says, so
# approving a read-only echo tests nothing on Claude — and a user approving an action is, by
# definition, approving a mutating one. Pi gates all bash via the extension, so a mutating
# command works as the single approval probe on BOTH harnesses.
MUTATE_PROMPT = (
    "Use the bash tool to run exactly: "
    "echo WROTE > /tmp/qa-$(hostname).txt && cat /tmp/qa-$(hostname).txt "
    "and reply with only its stdout."
)


def tool_ran(t: "Turn") -> bool:
    """Did ANY tool execute? The wire, never the reply."""
    return "tool-output-available" in t.frames


def outcome_for_input(t: "Turn", wanted_input: dict) -> str | None:
    """The outcome of the call carrying THIS input ("available"|"error"|"denied"), or None.

    Keyed by the command, NOT the toolCallId or the tool name, because on resume the harness
    RE-ISSUES the gated call under a brand-new toolCallId (and Claude names it `Terminal` while
    Pi names it `Bash`). Keying on either would look at the wrong call. And a turn routinely holds
    several calls — an auto-approved read-only one beside the gated one — so a turn-wide check
    gives false failures.
    """
    for call in t.tool_calls:
        if call.get("input") == wanted_input:
            out = t.tool_outcomes.get(call["toolCallId"])
            if out:
                return out
    return None


def template(
    cell: dict,
    tools: list | None = None,
    instructions: str | None = None,
    permission_default: str | None = None,
    mcps: list | None = None,
    harness_permissions: dict | None = None,
) -> dict:
    conn = cell.get("connection") or {"mode": "agenta", "slug": None}
    t = {
        "instructions": {
            "agents_md": instructions
            or "Be terse. Do exactly what is asked, nothing more."
        },
        "llm": {
            "model": cell["model"],
            "provider": cell["provider"],
            "connection": conn,
            "extras": {},
        },
        "tools": tools or [],
        "mcps": mcps or [],
        "skills": [],
        "harness": {"kind": cell["harness"]},
        "sandbox": {"kind": cell["sandbox"]},
    }
    if harness_permissions:
        # Layer-1: the three rule lists. On Pi these are the only lever over a built-in, since
        # built-ins are always active and are never listed in `tools`.
        t["harness"]["permissions"] = {
            "allow": harness_permissions.get("allow", []),
            "ask": harness_permissions.get("ask", []),
            "deny": harness_permissions.get("deny", []),
        }
    if permission_default:
        # Layer-2: the runner's permission posture. `ask` is what makes a tool call raise the
        # approval dock in the product — this is the real approval mechanism a user hits.
        t["runner"] = {
            "kind": "sidecar",
            "permissions": {"default": permission_default},
        }
    return t


def user_msg(text: str) -> dict:
    return {
        "id": str(uuid.uuid4()),
        "role": "user",
        "parts": [{"type": "text", "text": text}],
    }


class Turn:
    """One /invoke round trip, parsed off the wire."""

    def __init__(self) -> None:
        self.frames: list[str] = []
        self.text: list[str] = []
        self.approval: dict | None = None  # {approvalId, toolCallId}
        self.tool_calls: list[dict] = []  # {toolCallId, toolName, input}
        # Outcome per toolCallId: "available" | "error" | "denied". A turn can contain SEVERAL
        # tool calls (an agent often runs an auto-approved read-only call alongside the gated
        # one), so "did the tool run?" MUST be asked of the specific gated call, never of the
        # turn as a whole.
        self.tool_outcomes: dict[str, str] = {}
        # The PAYLOAD behind each outcome (output value or errorText), keyed by toolCallId.
        # Needed to replay a byte-faithful assistant UIMessage: the AI SDK ships the tool's
        # output back to the server on every subsequent turn's history, and the runner's
        # history fingerprint (session-pool.ts historyFingerprint) hashes tool-call ids out of
        # that history. A text-only replay drops them -> mismatch -> warm session evicted.
        self.tool_payloads: dict[str, dict] = {}
        # Parts in the ORDER the model actually produced them (mirrors AI SDK
        # `UIMessage.parts` arrival order): a list of {"kind": "text", "text": str} |
        # {"kind": "tool", "id": toolCallId}, consumed by assistant_message().
        self._segments: list[dict] = []
        self.finish_reason: str | None = None
        self.errors: list[str] = []
        # The CODED failure classes of this turn: the `data-agent-error` frames (a failure the
        # runner found mid-turn) and `status.failure_code` of a >=400 JSON body (a failure the
        # API found before the turn started).
        # The plain `error` frame carries display prose only; the code beside it is the runner's
        # stable class (`RunErrorCode` in engines/sandbox_agent/errors.ts —
        # `credential_delivery_failed`, `rate_limited`, `runner_error`, ...). A journey that
        # records the code can name WHY a run failed instead of matching on a message that
        # changes with the copy. Same source as `agent_error_frames` in
        # matrix_c5_first_call_race.py.
        self.error_codes: list[str] = []
        self.error_texts: list[str] = []
        # Set when invoke() abandoned the stream at its absolute deadline. HTTPX bounds each read,
        # never the whole turn, so a stream that keeps emitting bytes would otherwise run forever.
        self.hung: bool = False
        self.hung_reason: str = ""
        self.committed_revision: dict | None = None
        self.http_status: int = 0
        self.ms: int = 0

    @property
    def reply(self) -> str:
        return "".join(self.text).strip()

    def assistant_message(self) -> dict:
        """Rebuild this turn's reply as a FULL Vercel UIMessage — text AND tool parts, in the
        order the model produced them — so replaying it as history is byte-faithful to what the
        real frontend (AI SDK `useChat`) sends back on the next turn (`agentRequest.ts:401`).

        A text-only replay drops the assistant's tool parts, and the runner's history
        fingerprint (`session-pool.ts` `historyFingerprint`) hashes the ordered, deduped
        tool-call ids out of that history. Missing ids -> `mismatch (history)` on the next
        turn -> the warm session is EVICTED and every following turn runs cold. See
        `sdks/python/agenta/sdk/agents/adapters/vercel/messages.py` `_tool_part_blocks` for
        the exact states the server accepts on ingest — this mirrors them precisely:
        "output-available" + output, "output-error" + errorText, "output-denied" (no payload,
        read by `_approval_decision`'s state fallback as an inline deny).
        """
        by_id = {c["toolCallId"]: c for c in self.tool_calls}
        parts: list[dict] = []
        for seg in self._segments:
            if seg["kind"] == "text":
                if seg["text"]:
                    parts.append({"type": "text", "text": seg["text"]})
                continue
            call = by_id.get(seg["id"], {})
            part = {
                "type": f"tool-{call.get('toolName') or 'tool'}",
                "toolCallId": seg["id"],
                "input": call.get("input") or {},
            }
            outcome = self.tool_outcomes.get(seg["id"])
            payload = self.tool_payloads.get(seg["id"], {})
            if outcome == "available":
                part["state"] = "output-available"
                part["output"] = payload.get("output")
            elif outcome == "error":
                part["state"] = "output-error"
                part["errorText"] = payload.get("errorText")
            elif outcome == "denied":
                part["state"] = "output-denied"
            else:
                # No outcome landed within this turn (e.g. a call still awaiting an approval
                # decision) — mirror the AI SDK's in-flight tool-part state so the id still
                # rides the history, without fabricating a result it never produced.
                part["state"] = "input-available"
            parts.append(part)
        if not parts:
            parts.append({"type": "text", "text": self.reply})
        return {"id": str(uuid.uuid4()), "role": "assistant", "parts": parts}

    def summary(self) -> dict:
        return {
            "http": self.http_status,
            "ms": self.ms,
            "finish": self.finish_reason,
            "frames": self.frames,
            "tools": [t.get("toolName") for t in self.tool_calls],
            "approval": bool(self.approval),
            "errors": self.errors,
            "error_codes": self.error_codes,
            # The full prose of the coded error frames; `errors` cuts each frame at 300
            # characters, which drops the end of a long message such as the valid-model list.
            "error_texts": self.error_texts,
            "hung": self.hung,
            "reply": self.reply[:400],
        }


def _sse_lines(response, out_of_time):
    """Yield SSE lines from the response's byte stream, and `None` the moment time runs out.

    `iter_lines()` cannot be used where a deadline must hold: it only yields on a newline, so a
    stream that sends bytes without one (or nothing at all) never gives the caller a chance to
    check the clock. Reading chunks moves the check to every chunk boundary.

    `iter_bytes()`, NOT `iter_raw()`. `iter_raw()` hands over the bytes exactly as they arrived,
    which for a `Content-Encoding: gzip` (or deflate, or br) response is compressed data: the
    frames never parse, the turn ends with nothing, and no error says why. `iter_bytes()` is the
    same stream after HTTPX has decoded the content encoding, which is what `iter_lines()` was
    reading before.

    The clock is checked BEFORE every read, the first one included, by stepping the iterator by
    hand. `for chunk in response.iter_bytes()` starts a read and only then reaches the check, so
    setting the request up can eat the whole budget and the driver would still begin a read it
    cannot afford.

    Splitting on b"\n" before decoding is safe: a newline byte cannot appear inside a UTF-8
    multi-byte sequence, so no character is ever cut in half. Trailing CR is stripped for CRLF
    senders; a bare-CR line ending is not supported, and never was, because the emitter writes LF.
    """
    buffer = bytearray()
    chunks = iter(response.iter_bytes())
    while True:
        if out_of_time():
            yield None
            return
        try:
            chunk = next(chunks)
        except StopIteration:
            break
        buffer.extend(chunk)
        while True:
            index = buffer.find(b"\n")
            if index < 0:
                break
            line = bytes(buffer[:index])
            del buffer[: index + 1]
            yield line.rstrip(b"\r").decode("utf-8", "replace")
    if buffer:
        yield bytes(buffer).rstrip(b"\r").decode("utf-8", "replace")


def invoke(
    session_id: str,
    messages: list,
    params: dict,
    timeout: float = 300.0,
    deadline: float | None = None,
) -> Turn:
    """One turn. `timeout` is HTTPX's per-operation bound; `deadline` is an ABSOLUTE
    `time.monotonic()` value that bounds the WHOLE turn.

    The two are not the same guarantee and only the second one holds. HTTPX applies its timeout to
    connect, write, read and pool SEPARATELY, so a stream that keeps sending bytes never trips it
    and the turn runs forever. A caller that must come back at a known time (the concurrency
    journeys) passes a deadline, and three things enforce it:

      - The HTTPX timeout is lowered to whatever time is actually left, so connect, write, an
        error-body read, and a silent read cannot each be granted the full configured value when
        there are milliseconds left.
      - The body is read as RAW CHUNKS with the lines assembled here, and the deadline is checked
        per chunk. `iter_lines()` only yields on a newline, so a stream that sends bytes without
        one would never reach a check.
      - A read that times out past the deadline is recorded as hung rather than raised, because
        that is the same event seen from the other side.

    Without a deadline the behaviour is exactly what it always was, including the raise.
    """
    t = Turn()
    body = {
        "session_id": session_id,
        "data": {"inputs": {"messages": messages}, "parameters": {"agent": params}},
    }
    headers = {
        "Authorization": f"ApiKey {KEY}",
        "Accept": "text/event-stream",
        "x-ag-messages-format": "vercel",
        "Content-Type": "application/json",
    }
    start = time.time()

    def _remaining() -> float | None:
        return None if deadline is None else deadline - time.monotonic()

    def _out_of_time() -> bool:
        # At or below the floor counts as out of time. An operation that cannot fit in what is
        # left must not be started, rather than be given the floor as a grant.
        left = _remaining()
        return left is not None and left <= DEADLINE_FLOOR_SECONDS

    def _mark_hung() -> None:
        t.hung = True
        t.hung_reason = HUNG_AT_DEADLINE

    # Never START an operation the turn has no time for, and never grant one more time than the
    # turn has left.
    if _out_of_time():
        _mark_hung()
        t.ms = int((time.time() - start) * 1000)
        return t
    left = _remaining()
    effective = timeout if left is None else min(timeout, left)
    try:
        with httpx.Client(timeout=effective) as client:
            with client.stream(
                "POST",
                f"{BASE}/services/agent/v0/invoke",
                params={"project_id": PROJECT},
                json=body,
                headers=headers,
            ) as r:
                t.http_status = r.status_code
                if r.status_code >= 400:
                    # Reading the error body is a read like any other, and setting the request up
                    # may already have spent the budget. Check before it, not after.
                    if _out_of_time():
                        _mark_hung()
                        r.close()
                        t.ms = int((time.time() - start) * 1000)
                        return t
                    error_body = r.read().decode()
                    t.errors.append(f"HTTP {r.status_code}: {error_body[:500]}")
                    # A failure the API found before the turn started carries its code in
                    # `status.failure_code` of the JSON body.
                    try:
                        code = (json.loads(error_body).get("status") or {}).get(
                            "failure_code"
                        )
                    except (json.JSONDecodeError, AttributeError):
                        code = None
                    if code:
                        t.error_codes.append(str(code))
                    t.ms = int((time.time() - start) * 1000)
                    return t
                for line in _sse_lines(r, _out_of_time):
                    if line is None:
                        # The generator ran out of time. Abandon the stream where it is; the turn
                        # carries what it received plus the reason it stopped.
                        _mark_hung()
                        r.close()
                        break
                    if (
                        not line
                        or line.startswith(":")
                        or not line.startswith("data: ")
                    ):
                        continue
                    payload = line[6:]
                    if payload == "[DONE]":
                        break
                    try:
                        f = json.loads(payload)
                    except json.JSONDecodeError:
                        continue
                    ftype = f.get("type", "?")
                    t.frames.append(ftype)
                    if ftype == "text-delta":
                        delta = f.get("delta", "")
                        t.text.append(delta)
                        # Coalesce consecutive text-delta frames into ONE running text segment;
                        # a tool call between two text runs starts a NEW segment (see below), so
                        # this reproduces the AI SDK's interleaved part order.
                        if t._segments and t._segments[-1]["kind"] == "text":
                            t._segments[-1]["text"] += delta
                        else:
                            t._segments.append({"kind": "text", "text": delta})
                    elif ftype == "tool-input-available":
                        # CAREFUL: this frame is emitted REPEATEDLY for one tool call, carrying a
                        # progressively-built PARTIAL input, and `toolName` changes case along the way
                        # ("bash" while streaming -> "Bash" when complete). Only the LAST frame per
                        # toolCallId holds the real command. Keeping the first one approves a
                        # truncated command under the wrong name, the runner's decision key
                        # (name+args) misses the parked gate, and the approval re-parks forever.
                        call = {
                            "toolCallId": f.get("toolCallId"),
                            "toolName": f.get("toolName"),
                            "input": f.get("input"),
                        }
                        is_new_call = not any(
                            c["toolCallId"] == call["toolCallId"] for c in t.tool_calls
                        )
                        t.tool_calls = [
                            c
                            for c in t.tool_calls
                            if c["toolCallId"] != call["toolCallId"]
                        ] + [call]
                        # Segment position is fixed at FIRST appearance (when the call starts),
                        # never moved by later partial-input updates — that's when the AI SDK
                        # would have inserted the tool part into UIMessage.parts.
                        if is_new_call:
                            t._segments.append(
                                {"kind": "tool", "id": call["toolCallId"]}
                            )
                    elif ftype == "tool-approval-request":
                        t.approval = {
                            "approvalId": f.get("approvalId"),
                            "toolCallId": f.get("toolCallId"),
                        }
                    elif ftype in (
                        "tool-output-available",
                        "tool-output-error",
                        "tool-output-denied",
                    ):
                        tcid = f.get("toolCallId")
                        if tcid:
                            t.tool_outcomes[tcid] = ftype.replace("tool-output-", "")
                            if ftype == "tool-output-available":
                                t.tool_payloads[tcid] = {"output": f.get("output")}
                            elif ftype == "tool-output-error":
                                t.tool_payloads[tcid] = {
                                    "errorText": f.get("errorText")
                                }
                    elif ftype == "data-committed-revision":
                        t.committed_revision = f.get("data")
                    elif ftype == "data-agent-error":
                        # The coded twin of the `error` frame below. The SDK emits both for one
                        # failure (`_error_parts`, adapters/vercel/stream.py): this one carries the
                        # runner's stable code, the next one carries the prose. Keep the code, so a
                        # journey can report the CLASS of a failure.
                        data = f.get("data") or {}
                        code = data.get("code")
                        if code:
                            t.error_codes.append(str(code))
                        text = data.get("errorText")
                        if text:
                            t.error_texts.append(str(text))
                        # The chat surface renders this frame as the error card, so a turn that
                        # carries it failed even when no plain `error` frame follows.
                        t.errors.append(json.dumps(f)[:300])
                    elif ftype == "error":
                        t.errors.append(json.dumps(f)[:300])
                    elif ftype == "finish":
                        t.finish_reason = f.get("finishReason")
    except httpx.TimeoutException:
        # A read that ran out of time IS the deadline, seen from HTTPX's side: the effective
        # timeout above was lowered to the time remaining. Record it the same way, so a turn
        # that produced no bytes at all is not a driver crash. With no deadline the caller
        # asked for the old behaviour and still gets the raise.
        if deadline is None:
            raise
        t.hung = True
        t.hung_reason = HUNG_AT_DEADLINE
    t.ms = int((time.time() - start) * 1000)
    return t


def approval_reply(turn: Turn, approved: bool) -> dict:
    """Rebuild the paused assistant message with the decision inline — exactly what the browser
    does (addToolApprovalResponse -> re-POST the history). NOT the out-of-band REST route.

    Reuses assistant_message() so the replay carries EVERY part of the paused turn — any
    preceding text and any other tool call beside the gated one — not just the gated part in
    isolation. A turn routinely holds an auto-approved read-only call next to the gated one
    (see Turn.tool_outcomes); dropping it here would omit a toolCallId from history and trip
    the runner's history fingerprint, evicting the warm session (see assistant_message()).
    """
    message = turn.assistant_message()
    for part in message["parts"]:
        if part.get("toolCallId") == turn.approval["toolCallId"]:
            part["state"] = "approval-responded"
            part["approval"] = {"id": turn.approval["approvalId"], "approved": approved}
            return message
    raise ValueError(
        "approval_reply: gated tool call missing from the assistant message"
    )


# ---------------------------------------------------------------------------
# Journeys
# ---------------------------------------------------------------------------


def j1_chat(cell: dict) -> dict:
    """J1: the agent answers at all."""
    s = str(uuid.uuid4())
    t = invoke(s, [user_msg("Reply with exactly: PONG")], template(cell))
    ok = t.finish_reason == "stop" and "PONG" in t.reply.upper() and not t.errors
    return {
        "pass": ok,
        "why": "finish=stop and reply contains PONG",
        "session_id": s,
        "turn": t.summary(),
    }


def j3_tool(cell: dict) -> dict:
    """J3: a tool really executed — proven by a token only a real shell can produce."""
    s = str(uuid.uuid4())
    t = invoke(
        s,
        [user_msg(BASH_PROMPT)],
        template(
            cell,
            instructions="Use the bash tool when asked to run a command. Report only its stdout.",
            permission_default="allow",
        ),
    )
    bash_call, _ = _bash_call_outcome(t)
    shell_token = (
        bash_token_from_output(t, bash_call["toolCallId"]) if bash_call else None
    )
    ok = (
        tool_ran(t)
        and shell_token is not None
        and reply_carries_token(t.reply, shell_token)
        and not t.errors
    )
    return {
        "pass": ok,
        "why": "wire shows tool-output-available AND the reply carries a token only a real shell could emit, with no wire errors",
        "session_id": s,
        "turn": t.summary(),
    }


def _approval_flow(
    cell: dict,
    approved: bool,
    timeout: float = 300.0,
    deadline: float | None = None,
    session_id: str | None = None,
    prompt: str | None = None,
) -> dict:
    """J4: with permission `ask`, a tool call must PAUSE with a tool-approval-request, then
    resume on the user's decision — the same in-band protocol the browser uses.

    The probe differs per harness because the gates live in different places. Claude/Pi gate the
    builtin `bash`, so the probe is a shell command. Codex shell stays gateless under the default
    `agent-full-access` mode (codex only raises exec approval when its filesystem sandbox is
    restricted, and full access is not), but codex MCP/Agenta TOOL calls raise codex-native
    `tool-approval-request` frames that park warm since the D-008 amendment (2026-07-31, the
    patched codex-acp full-access preset). So the codex probe is the self-contained
    `list_connections` platform tool with per-tool `permission: "ask"` — empty arguments, so the
    resume matches on input exactly. Verified across {local, daytona} x {warm, cold} in
    docs/design/codex-harness/reports/warm-approvals-qa.md.

    `timeout` bounds EACH of the two turns, so a caller that runs this beside other work has to
    budget two of them, and `deadline` bounds the whole flow in absolute time. The `crosstalk`
    journey passes both, plus its own `session_id` (so a record exists even if the flow never
    returns) and its own `prompt` (a mutating command carrying a nonce, so the resumed output can
    be told apart from every other flow in the journey). `prompt` is ignored on codex, whose gate
    rides a platform tool rather than the shell.
    """
    s = session_id or str(uuid.uuid4())
    if cell["harness"] == "codex":
        params = template(
            cell,
            tools=[{"type": "platform", "op": "list_connections", "permission": "ask"}],
            instructions=(
                "Be terse. When asked to list connections, call the list_connections tool."
            ),
        )
        msgs = [user_msg("List my connections using the list_connections tool.")]
    else:
        params = template(
            cell,
            instructions="Use the bash tool when asked to run a command. Report only its stdout.",
            permission_default="ask",
        )
        msgs = [user_msg(prompt or MUTATE_PROMPT)]
    t1 = invoke(s, msgs, params, timeout=timeout, deadline=deadline)

    if not t1.approval:
        return {
            "pass": False,
            "why": "expected a tool-approval-request frame; the gate never fired",
            "session_id": s,
            "turn": t1.summary(),
        }
    # A paused turn finishes with reason "other", not "stop".
    paused_ok = t1.finish_reason == "other"

    gated_call = next(
        (c for c in t1.tool_calls if c["toolCallId"] == t1.approval["toolCallId"]),
        t1.tool_calls[-1] if t1.tool_calls else {},
    )
    gated_input = gated_call.get("input") or {}
    msgs = msgs + [approval_reply(t1, approved)]
    t2 = invoke(s, msgs, params, timeout=timeout, deadline=deadline)
    outcome = outcome_for_input(t2, gated_input)

    # Require the turn to have actually paused (paused_ok) and the resume to have reached a
    # definite, error-free, non-re-parked state (not t2.errors, not t2.approval) before trusting
    # `outcome` at all — otherwise an indeterminate resume (outcome=None from a failed resume or
    # a re-parked gate) reads as a silent PASS on the deny branch below.
    #
    # A CODED error on either turn fails the flow whatever the outcome says. A run whose
    # credentials never arrived can still park a gate and still report a tool outcome, and
    # reading that as a healthy approval is how a credential fault hides inside a green
    # approval journey. The resume must also END, with `finish=stop`: a resume that stopped for
    # any other reason did not complete the decision the user made.
    clean = not t1.error_codes and not t2.error_codes and not t1.hung and not t2.hung
    resumed_stop = t2.finish_reason == "stop"
    if approved:
        ok = (
            paused_ok
            and outcome == "available"
            and not t2.errors
            and not t2.approval
            and clean
            and resumed_stop
        )
        why = (
            f"approved: the gated command executed after approval (outcome={outcome}, "
            f"paused finish=other: {paused_ok}, resumed finish=stop: {resumed_stop}, "
            f"no coded error and neither turn hung: {clean})"
        )
    else:
        # Denied: the gated COMMAND must never have executed. Assert the WIRE, never the reply —
        # a denied model will happily hallucinate the output it never received. Require the
        # precise "denied" outcome (not merely "not available") so an indeterminate or errored
        # resume can't be misread as a successful deny.
        ok = (
            paused_ok
            and outcome == "denied"
            and not t2.errors
            and not t2.approval
            and clean
            and resumed_stop
        )
        why = (
            f"denied: the gated command never executed (outcome={outcome}, "
            f"resumed finish=stop: {resumed_stop}, no coded error and neither turn hung: "
            f"{clean})"
        )
    # Everything the resumed turn produced, reply and tool output alike. A caller that gave this
    # flow a nonce reads its proof here: the model does not always repeat a command's stdout in
    # prose, so the tool payload has to count too.
    resumed_output = " ".join(
        [t2.reply]
        + [
            str(payload.get("output") or payload.get("errorText") or "")
            for payload in t2.tool_payloads.values()
        ]
    )
    return {
        "pass": ok,
        "why": why,
        "paused_finish_other": paused_ok,
        "resumed_finish": t2.finish_reason,
        "hung": bool(t1.hung or t2.hung),
        "error_codes": sorted(set(t1.error_codes + t2.error_codes)),
        # The session id rides the result so a caller that runs several approval flows at the
        # same time (the `crosstalk` journey) can name which conversation each record belongs to.
        "session_id": s,
        "resumed_output": resumed_output[:600],
        "turn_paused": t1.summary(),
        "turn_resumed": t2.summary(),
    }


def j4_approve(cell: dict) -> dict:
    return _approval_flow(cell, approved=True)


def j4_deny(cell: dict) -> dict:
    return _approval_flow(cell, approved=False)


# --------------------------------------------------------------------------------------------
# Continuity: warm / cold 1 / cold 2, over a store-backed durable working directory.
#
# The tier vocabulary is NOT invented here — it is the one the codex approvals QA already uses
# (docs/design/codex-harness/reports/warm-approvals-qa.md):
#
#   warm    same daemon, same live mount. The keep-alive pool serves the turn in place
#           (`[keepalive] hit-continue`).
#   cold 1  the session was EVICTED, the runner process is alive. The pool entry is torn down —
#           which unmounts the durable cwd — and the next turn rebuilds and REMOUNTS it.
#   cold 2  the runner REPLICA was replaced. A different process serves the session.
#
# Why the tiers are a release-gate dimension at all: the session working directory is a geesefs
# mount over S3, and a cwd only makes the round trip through the object store when something
# unmounts and remounts it. A single-turn check, or a multi-turn check that stays warm, never
# takes that trip — which is exactly how #5692 shipped (a symlink inside the durable cwd came
# back from S3 as a 0-byte object; the second turn read it and failed). Same class as the two
# durable-cwd limitations already designed around: SQLite WAL (CODEX_SQLITE_HOME is split onto
# container-local disk) and hard links.
#
# The store dimension is therefore a PRECONDITION, not a nice-to-have. `mount.ts` degrades
# silently to an ephemeral directory when the sign call 503s ("running without this mount" ->
# `mount degraded kind=session_cwd cause=sign_returned_no_mount`), and every turn still looks
# fine. A continuity journey that ran on an ephemeral cwd would go green while proving nothing,
# so these journeys resolve the session's durable mount through the API FIRST and refuse to
# report a pass without it (SKIP by default, FAIL with --require-store).
# --------------------------------------------------------------------------------------------

# Set from the CLI in main(); see the flags for what each one means.
REQUIRE_STORE = False
STORE_SETTLE_SECONDS = 45.0
COLD2_REPLACE_CMD: str | None = None
# A hung operator hook must not hang the whole gate run.
COLD2_REPLACE_TIMEOUT_SECONDS = 180.0
# The replacement replica may still be coming up when the hook returns, so a resume sent at once
# races its startup and fails for an unrelated, misleading reason. The approval-matrix driver
# waits for container health plus the same margin
# (docs/design/codex-harness/spike/scripts/codex-approval-matrix-qa.py).
COLD2_SETTLE_SECONDS = 20.0

# How long the `park` tier idles so the session pool expires the session on its own. The runner
# parks a Daytona session at `AGENTA_RUNNER_DAYTONA_SESSION_IDLE_TTL_MS` (120s by default), and an
# idle expiry STOPS the sandbox rather than deleting it — which is what makes the next turn a
# reconnect. Override with --park-wait when a deployment runs a different TTL.
PARK_IDLE_TTL_SECONDS = 120.0
PARK_MARGIN_SECONDS = 45.0

CWD_PROBE_FILE = "qa-cwd.txt"
STORE_PROBE_FILE = "qa-store.txt"

# Turn 1 plants a token that is unguessable AND absent from the transcript: the value is produced
# by the shell inside the sandbox (`$(hostname)`/`$(date +%s)`), the command only carries the
# expression, and the redirect means the tool output is empty. So when a later turn replies with
# that exact string, the model cannot have recited it from history — it read the durable file.
# (LESSONS #2: never assert on prose the model could have computed. This one it cannot.)
CWD_WRITE_PROMPT = (
    "Use the bash tool to run exactly: "
    f"echo QA-CWD-$(hostname)-$(date +%s) > {CWD_PROBE_FILE} "
    "and then reply with only: WROTE"
)
CWD_TOKEN_RE = re.compile(r"QA-CWD-\S+")


def _cwd_mount_id(session_id: str) -> tuple[str | None, str]:
    """The session's durable `cwd` mount id, or None with the reason.

    `GET /api/sessions/mounts/?session_id=...` is the read side of the same row the runner signs
    on every turn (`POST /sessions/mounts/sign?session_id=...&name=cwd`, mount.ts). A mount row
    means the store handed out credentials for this session; no row means the run degraded to an
    ephemeral cwd and nothing that follows can be trusted as continuity evidence.
    """
    try:
        r = api_call("GET", "/sessions/mounts/", params={"session_id": session_id})
    except Exception as e:  # a transport failure is a reason, not a crash
        return None, f"sessions/mounts query failed: {type(e).__name__}: {e}"
    if r.status_code == 503:
        return None, "the deployment has no object store configured (mounts 503)"
    if r.status_code != 200:
        return None, f"sessions/mounts HTTP {r.status_code}: {r.text[:160]}"
    # The stored `name` IS the slugified mount name (mounts/service.py
    # get_or_create_session_mount), so the cwd mount is exactly `name == "cwd"`; the other
    # session-scoped mounts are the per-harness transcript dirs (`claude-projects`,
    # `pi-sessions`) and must not stand in for it.
    mounts = r.json().get("mounts") or []
    cwd = next((m for m in mounts if m.get("name") == "cwd"), None)
    if not cwd:
        return None, (
            "no durable cwd mount exists for this session — the runner ran on an EPHEMERAL "
            "directory (grep the runner log for `mount degraded kind=session_cwd`), so a green "
            "continuity result here would prove nothing about the object store"
        )
    return str(cwd.get("id")), f"durable cwd mount {cwd.get('id')}"


def _store_read(
    mount_id: str, path: str, settle: float = 0.0
) -> tuple[str | None, str]:
    """Read a file straight out of the OBJECT STORE, server-side, bypassing the runner entirely.

    `GET /api/mounts/{id}/files?read=<path>` goes to S3, not to the FUSE mount, so a hit proves
    the bytes really landed in the store. `settle` polls, because geesefs uploads on close and a
    just-written file can take a moment to appear as an object.
    """
    deadline = time.time() + max(settle, 0.0)
    last = ""
    while True:
        r = api_call("GET", f"/mounts/{mount_id}/files", params={"read": path})
        if r.status_code == 200:
            return r.json().get("content"), "read from the object store"
        if r.status_code == 503:
            return None, "the deployment has no object store configured (mounts 503)"
        last = f"HTTP {r.status_code}: {r.text[:120]}"
        if time.time() >= deadline:
            return None, f"{path} is not in the object store ({last})"
        time.sleep(3)


def _store_write(mount_id: str, path: str, content: str) -> tuple[bool, str]:
    """Write a file into the object store from the CLIENT side (`PUT .../files?path=`, raw body).

    The agent never saw this content. If a later turn can `cat` it, that turn's cwd is provably
    resolving to this store prefix.
    """
    r = api_call(
        "PUT", f"/mounts/{mount_id}/files", params={"path": path}, content=content
    )
    if r.status_code == 200:
        return True, "wrote a store-only file"
    return False, f"store write HTTP {r.status_code}: {r.text[:120]}"


def _zero_byte_entries(mount_id: str) -> list:
    """Paths in the durable cwd whose stored object is 0 bytes.

    Informational, never a verdict: a 0-byte object is the store-side fingerprint of an entry S3
    cannot represent (a symlink lands exactly this way — #5692), so it is worth surfacing next to
    every continuity result even when the run is green.
    """
    r = api_call("GET", f"/mounts/{mount_id}/files", params={"limit": 200})
    if r.status_code != 200:
        return []
    return [
        f.get("path")
        for f in (r.json().get("files") or [])
        if not f.get("is_folder") and f.get("size") == 0
    ]


def _turn_ledger(session_id: str, limit: int = 20) -> list:
    """The session's turn rows, newest first — the only continuity signal a pure HTTP client can
    see. The runner writes `agent_session_id` and `sandbox_id` per turn
    (`session-continuity-durable.ts` -> `POST /sessions/turns/`); nothing about warm-vs-cold ever
    reaches the SSE stream. Empty list when the ledger is unavailable."""
    r = api_call(
        "POST",
        "/sessions/turns/query",
        json={
            "query": {"session_id": session_id},
            "windowing": {"limit": limit, "order": "descending"},
        },
    )
    if r.status_code != 200:
        return []
    return r.json().get("turns") or []


def _ledger_ids(session_id: str) -> tuple[list, list]:
    """(agent_session_ids, sandbox_ids) seen across the session's ledger rows, order-insensitive
    and de-duplicated. Two distinct agent session ids means the harness session was rebuilt; two
    distinct sandbox ids means the sandbox itself was replaced."""
    rows = _turn_ledger(session_id)
    agents = list(
        {r.get("agent_session_id") for r in rows if r.get("agent_session_id")}
    )
    sandboxes = list({r.get("sandbox_id") for r in rows if r.get("sandbox_id")})
    return agents, sandboxes


def _continuity(cell: dict, tier: str) -> dict:
    """The shared body of `warm` / `cold1` / `cold2`: multi-turn, over a store-backed cwd.

    Shape, identical in all three tiers except the transition in the middle:

      1. turn 1 — the agent writes an unguessable, shell-generated token into `qa-cwd.txt` in its
         working directory.
      2. the CLIENT reads that file back through the mounts API. This is the store precondition:
         it proves the cwd is object-store backed, and it teaches the client the true token.
      3. the CLIENT writes `qa-store.txt` into the same store prefix — content the agent has
         never seen and that exists ONLY as an object.
      4. the transition: nothing (warm), a forced eviction (cold 1), or a replica replacement
         (cold 2).
      5. the final turn reads both files back.

    What each piece of evidence actually proves — the point being that "turn 2 replied" proves
    nothing, and on a warm daemon a broken durable cwd still answers:

      - `qa-cwd.txt` visible in the STORE  -> the working directory is durable, not ephemeral.
      - `qa-cwd.txt` returned by the AGENT after the transition -> the directory survived the
        transition with its content intact. On the cold tiers this is the exact shape of #5692:
        the cwd went to S3 and came back, and anything the store cannot represent comes back
        wrong.
      - `qa-store.txt` returned by the AGENT -> that turn's cwd resolves to the same store prefix
        the client wrote to (store-only content cannot reach the agent any other way).
      - the turn ledger's `agent_session_id` / `sandbox_id` -> tier corroboration (warm asserts
        they did not change; the cold tiers report them).

    The runner log remains the definitive tier witness, so every result carries the exact grep:
    `[keepalive] hit-continue` for warm, `[keepalive] mismatch (config) ...; evict + cold` for
    cold 1, and a fresh `[keepalive] miss ...; cold` from a new replica for cold 2.
    """
    s = str(uuid.uuid4())
    params = template(
        cell,
        instructions="Use the bash tool when asked to run a command. Report only its stdout.",
        permission_default="allow",
    )
    msgs = [user_msg(CWD_WRITE_PROMPT)]
    t1 = invoke(s, msgs, params)
    if t1.errors:
        return {
            "pass": False,
            "why": f"turn 1 (the durable write) errored: {t1.errors[:1]}",
            "turn_write": t1.summary(),
        }
    msgs = msgs + [t1.assistant_message()]

    mount_id, mount_why = _cwd_mount_id(s)
    if not mount_id:
        # Never a PASS: without a store-backed cwd this cell cannot say anything about
        # continuity, and a silent green here is precisely how the class of bug escapes.
        verdict = {"pass": False} if REQUIRE_STORE else {"skip": True}
        return {
            **verdict,
            "why": f"{tier}: {mount_why}. Run the gate against a store-backed deployment.",
            "turn_write": t1.summary(),
        }

    token, read_why = _store_read(mount_id, CWD_PROBE_FILE, settle=STORE_SETTLE_SECONDS)
    token = (token or "").strip()
    if not CWD_TOKEN_RE.fullmatch(token):
        return {
            "pass": False,
            "why": (
                f"{tier}: the durable cwd holds no usable {CWD_PROBE_FILE} object ({read_why}); "
                "either the agent never wrote it or geesefs never flushed it to the store"
            ),
            "mount_id": mount_id,
            "turn_write": t1.summary(),
        }

    store_token = f"QA-STORE-{uuid.uuid4().hex[:12]}"
    wrote, write_why = _store_write(mount_id, STORE_PROBE_FILE, store_token)
    if not wrote:
        return {"pass": False, "why": f"{tier}: {write_why}", "mount_id": mount_id}

    transition = ""
    if tier == "warm":
        # Stay on the live daemon: one filler turn, so the read-back is genuinely turn 3 of one
        # session rather than a two-turn special case.
        msgs = msgs + [user_msg("Reply with exactly: TWO")]
        t_mid = invoke(s, msgs, params)
        if t_mid.errors:
            return {
                "pass": False,
                "why": f"warm: turn 2 errored: {t_mid.errors[:1]}",
                "turn": t_mid.summary(),
            }
        msgs = msgs + [t_mid.assistant_message()]
        transition = "none (same daemon, same live mount)"
    elif tier == "cold1":
        # Force the eviction from the CLIENT, with byte-faithful history, by moving a facet that
        # CANNOT be applied to a running environment.
        #
        # THIS USED TO EDIT `instructions.agents_md`, AND THAT STOPPED WORKING FOR A WHILE. The v1
        # lifecycle work made `agentsMd` (the `workspaceFiles` facet) a LIVE route, so an
        # instructions edit was satisfied in place: the sandbox was never torn down, the durable
        # cwd was never unmounted, and this tier would have gone on passing while measuring warm
        # reuse — a false green, and one that also dissolves `park`'s rationale, since park's "one
        # sandbox id is meaningful" argument rests on cold1 reporting two on the same deployment.
        #
        # That live route has since been withdrawn (no harness re-reads its instruction file, so
        # the edit never took effect — see `matrix_l5_live_route_observed.py`), which means an
        # instructions edit would force an eviction again today. The forcing function stays on
        # `harness.permissions` anyway: it is the `harnessSession` facet -> `reopen-session`, which
        # is deliberately NOT live and can never BECOME live, because a permission change must
        # never be routed through an in-place refresh. A tier that depends on a route staying
        # escalated should depend on the one that is escalated by policy, not by capability.
        #
        # A rule naming a tool this journey never calls moves the facet without changing what the
        # turn may do, so the transition cannot be confused with a behaviour change.
        params = json.loads(json.dumps(params))
        params.setdefault("harness", {})["permissions"] = {
            "allow": [],
            "ask": [f"QaNeverCalledTool{uuid.uuid4().hex[:8]}"],
            "deny": [],
        }
        transition = (
            "harnessSession facet change (a permission rule) -> not live-applicable, so the "
            "runner evicts the pooled session and rebuilds cold"
        )
    elif tier == "park":
        # Change NOTHING and simply wait. That is the whole point: a config change makes the
        # runner delete the sandbox and build a fresh one (that is `cold1`), whereas an idle
        # expiry PARKS it — the sandbox is stopped, not deleted, and the next turn reconnects to
        # the same one. Parking is by far the most common resume in real usage, because the pool
        # TTL is two minutes, and until this tier existed the gate never once exercised it.
        #
        # On Daytona it is the only journey that proves a credential Secret still resolves after
        # a stop/start. Every other tier either keeps the sandbox alive or builds a new one with
        # freshly created Secrets, so a Secret that silently stopped substituting on restart
        # would leave the whole matrix green.
        wait = PARK_IDLE_TTL_SECONDS + PARK_MARGIN_SECONDS
        time.sleep(wait)
        transition = (
            f"{int(wait)}s idle, so the session pool expires the session and PARKS the sandbox "
            "(stop, not delete); the next turn must reconnect to it"
        )
    elif tier == "cold2":
        if not COLD2_REPLACE_CMD:
            return {
                "skip": True,
                "why": (
                    "cold 2 needs the runner replica REPLACED, which no HTTP client can do. Pass "
                    "--cold2-replace-cmd (or set AGENTA_QA_RUNNER_REPLACE_CMD) to a command that "
                    "SIGKILLs the runner replica AND starts the replacement — e.g. "
                    "`docker kill -s KILL <runner> && docker start <runner>` followed by a wait "
                    "for health. It must be SIGKILL: on SIGTERM the runner runs its shutdown "
                    "handler and destroys every sandbox it owns, including the session this cell "
                    "wants to resume (warm-approvals-qa.md). And it must start the container "
                    "explicitly: Docker treats an operator-issued kill as a manual stop and skips "
                    "the `always` restart policy, so a bare `docker kill` leaves the runner down "
                    "for every later cell (measured 2026-09-10: seven minutes down before a human "
                    "noticed; with the explicit start, back in about forty seconds)."
                ),
            }
        try:
            # `shell=True` on an operator-supplied hook (a flag or an env var set by whoever
            # runs the gate), never on anything that came off the wire. Bounded, because a hook
            # that hangs would otherwise hang the entire gate run with no output.
            proc = subprocess.run(
                COLD2_REPLACE_CMD,
                shell=True,
                capture_output=True,
                text=True,
                timeout=COLD2_REPLACE_TIMEOUT_SECONDS,
            )
        except subprocess.TimeoutExpired:
            return {
                "pass": False,
                "why": (
                    "cold 2: the replica-replacement command did not finish within "
                    f"{COLD2_REPLACE_TIMEOUT_SECONDS:.0f}s. The hook must return once the "
                    "replacement replica is serving, not block on it."
                ),
            }
        if proc.returncode != 0:
            return {
                "pass": False,
                "why": f"cold 2: the replica-replacement command failed ({proc.returncode}): {proc.stderr[:200]}",
            }
        # No lease to wait out: the next turn has a new turn id, so the API binds it to the
        # replacement replica on its first beat. Only the replacement's own startup is waited.
        wait = COLD2_SETTLE_SECONDS
        time.sleep(wait)
        transition = f"replica replaced via the operator hook, then {int(wait)}s for it to settle"
    else:  # pragma: no cover - guarded by the JOURNEYS table
        raise ValueError(f"unknown continuity tier {tier}")

    read_prompt = (
        f"Use the bash tool to run exactly: cat {CWD_PROBE_FILE} {STORE_PROBE_FILE} "
        "and reply with only its stdout."
        if tier != "warm"
        # A warm turn keeps the SAME live geesefs mount, so a file the client wrote straight into
        # S3 behind that mount is not guaranteed to be visible; asking for it would make the warm
        # cell fail for a reason that has nothing to do with continuity.
        else f"Use the bash tool to run exactly: cat {CWD_PROBE_FILE} and reply with only its stdout."
    )
    msgs = msgs + [user_msg(read_prompt)]
    t_last = invoke(s, msgs, params)

    zero_byte = _zero_byte_entries(mount_id)
    agents, sandboxes = _ledger_ids(s)
    evidence = {
        "tier": tier,
        "transition": transition,
        "mount_id": mount_id,
        "cwd_token_in_store": True,
        # Kept as corroboration only (the old warm journey's single signal): a cold turn pays for
        # a rebuilt session and a remount, a warm one does not. Never a verdict on its own — see
        # STATUS.md F-2.
        "times_ms": {"first": t1.ms, "last": t_last.ms},
        "agent_session_ids": agents,
        "sandbox_ids": sandboxes,
        "zero_byte_objects_in_cwd": zero_byte,
        "runner_log_grep": {
            "warm": "[keepalive] hit-continue",
            "cold1": "[keepalive] mismatch (config) ...; evict + cold",
            "cold2": "[keepalive] miss ...; cold  (from a replica id you have not seen before)",
            "park": "[keepalive] evict ... reason=expire, then `reconnected sandbox=<id>`",
        }[tier],
    }

    # Local cold 2 asserts the same resume as remote. The dead replica took its local sandbox
    # with it, and the replacement rebuilds the conversation from the durable working directory
    # in the object store. The runner has no runtime refusal for a local session on another
    # replica: the chart keeps the local provider at one runner instead.
    reply = t_last.reply
    cwd_back = token in reply
    store_back = store_token in reply if tier != "warm" else None
    ok = cwd_back and not t_last.errors and (store_back is not False)

    if tier == "park":
        # A reconnect and a rebuild BOTH answer and both return the token, so the reply cannot
        # tell them apart. The SANDBOX ID can: reconnecting to a parked sandbox keeps it, while a
        # rebuild creates a new one. `cold1` on the same deployment reports two sandbox ids for
        # exactly that reason, which is what makes one id here meaningful rather than assumed.
        #
        # The harness session id deliberately does NOT change, and an earlier version of this
        # check wrongly required that it did. Preserving it across a rebuilt session is the entire
        # job of the runner's session-continuity store, so demanding a new one asserted the
        # opposite of the intended behaviour and failed a correct product.
        #
        # What this tier cannot separate from the client alone is "parked and reconnected" versus
        # "still pooled and served warm", since both keep the sandbox. The transition handles that
        # by construction: it idles well past the pool TTL, so the session cannot still be pooled.
        # The definitive witness stays the runner log line quoted in the evidence.
        #
        # An empty ledger is missing evidence, not evidence of success, exactly as in `warm`.
        ledger_available = bool(agents or sandboxes)
        same_sandbox = len(sandboxes) == 1
        evidence["ledger_available"] = ledger_available
        evidence["reconnected_same_sandbox"] = same_sandbox
        ok = ok and ledger_available and same_sandbox

    if tier == "cold1":
        # ASSERT the rebuild, do not merely report it.
        #
        # This tier only means something if the transition actually evicted the session: the whole
        # point is that the durable cwd was unmounted and remounted, which is where #5692 lives. A
        # reply carrying the token proves nothing on its own, because a session that was never
        # evicted answers exactly the same way — that is how the old `agents_md` forcing function
        # could rot into a warm-reuse test without anyone noticing. TWO distinct sandbox ids is
        # the stored witness that the sandbox really was replaced.
        #
        # An empty ledger fails here for the same reason it fails in `warm` and `park`: missing
        # evidence is not evidence.
        ledger_available = bool(agents or sandboxes)
        rebuilt = len(sandboxes) >= 2
        evidence["ledger_available"] = ledger_available
        evidence["rebuilt_sandbox"] = rebuilt
        ok = ok and ledger_available and rebuilt

    if tier == "warm":
        # A warm continuation cannot have rebuilt the harness session or the sandbox. More than
        # one distinct id across the ledger means the turn was NOT served warm, so the cell did
        # not test the tier it claims (the runner log grep says which mismatch evicted it).
        #
        # Exactly one, not "at most one": an EMPTY ledger is missing evidence, not evidence of
        # stability (`_turn_ledger` returns [] on any non-200), and letting it pass would be the
        # same false green this whole journey exists to remove.
        ledger_available = bool(agents or sandboxes)
        warm_ids_stable = len(agents) == 1 and len(sandboxes) == 1
        evidence["ledger_available"] = ledger_available
        evidence["warm_ids_stable"] = warm_ids_stable
        ok = ok and warm_ids_stable

    why = {
        "warm": (
            f"warm: 3 turns on one live daemon; the durable cwd token survived (in reply={cwd_back}), "
            f"and the turn ledger shows a single harness session + sandbox (stable={evidence.get('warm_ids_stable')}"
            + (
                ""
                if evidence.get("ledger_available", True)
                else "; the turn ledger returned NO rows, so there is no warm corroboration to "
                "read — check that the deployment records session turns"
            )
            + ")"
        ),
        "cold1": (
            f"cold 1: the pooled session was evicted and rebuilt on the same runner "
            f"(two sandbox ids in the ledger={evidence.get('rebuilt_sandbox')} — one id would mean "
            f"the change was applied in place and this tier measured warm reuse); the cwd token "
            f"came back from the store (in reply={cwd_back}) and the agent read a file that only "
            f"ever existed as an object (store-only file readable={store_back})"
        ),
        "park": (
            f"park: the session idled past the pool TTL so the sandbox was PARKED, and the next "
            f"turn reconnected to the SAME sandbox rather than rebuilding one "
            f"(same sandbox across turns={evidence.get('reconnected_same_sandbox')}, versus two "
            f"sandbox ids on cold1); the cwd token came back "
            f"(in reply={cwd_back}) and the store-only file was readable ({store_back})"
            + (
                ". On Daytona this is the one tier that proves a credential Secret still "
                "resolves after the sandbox was stopped and started again"
                if cell["sandbox"] == "daytona"
                else ""
            )
        ),
        "cold2": (
            f"cold 2: the replica was replaced; the cwd token came back (in reply={cwd_back}) and "
            f"the store-only file was readable ({store_back}) — the resume remounted the cwd from "
            "the object store on a different process"
            + (
                ". On a local sandbox this is the whole point: the dead replica took its sandbox "
                "with it, so the conversation had to come back from the object store alone"
                if cell["sandbox"] == "local"
                else ""
            )
        ),
    }[tier]
    return {
        "pass": bool(ok),
        "why": why,
        "session_id": s,
        "cwd_token": token,
        "evidence": evidence,
        "turn_write": t1.summary(),
        "turn_resumed": t_last.summary(),
    }


def j6_warm(cell: dict) -> dict:
    """Warm resume: same daemon, same live mount, three turns, durable cwd intact."""
    return _continuity(cell, "warm")


def j6_cold1(cell: dict) -> dict:
    """Cold 1: session evicted, runner alive. The durable cwd is unmounted and remounted from the
    object store between turns — the round trip that #5692 needed to surface."""
    return _continuity(cell, "cold1")


# A syntactically plausible key that no provider will ever accept. It must LOOK like a key so the
# request reaches the provider and comes back as an auth failure, rather than being rejected by
# local validation before the credential is ever used.
ROTATION_DECOY_KEY = "sk-agenta-qa-rotation-decoy-000000000000000000000000000000"


def _vault_provider_secret(provider: str) -> dict | None:
    """The vault `provider_key` record for this provider, or None."""
    r = api_call("GET", "/vault/v1/secrets/")
    if r.status_code != 200:
        return None
    for secret in r.json():
        data = secret.get("data") or {}
        if secret.get("kind") == "provider_key" and data.get("kind") == provider:
            return secret
    return None


def _set_vault_provider_key(secret: dict, value: str) -> bool:
    """Replace a provider_key record's key value, keeping everything else as it was."""
    data = json.loads(json.dumps(secret.get("data") or {}))
    data.setdefault("provider", {})["key"] = value
    r = api_call(
        "PUT",
        f"/vault/v1/secrets/{secret['id']}",
        json={
            "header": secret.get("header") or {},
            "secret": {"kind": secret.get("kind"), "data": data},
        },
    )
    return r.status_code < 400


def j_rotate(cell: dict) -> dict:
    """Rotate the provider key MID-CONVERSATION, then keep talking.

    The question this answers is one no other journey asks: when someone changes a key in the
    vault while a session is live, does the next turn use the NEW value, and does the conversation
    survive the rebuild that requires?

    It matters most on Daytona. Credential values are deliberately excluded from the session's
    configuration fingerprint and live only in a separate credential epoch, so the epoch check is
    the ONLY thing that notices a rotation. If it ever stopped noticing, a warm sandbox would go
    on serving the old key, a revoked credential would keep working, and every other journey in
    this gate would still be green.

    The proof is a round trip through a decoy, which needs no second real key:

      1. turn 1 writes an unguessable token into the durable working directory;
      2. the vault key is replaced with a decoy that no provider accepts;
      3. turn 2 MUST fail. A success here is the bug: it means the runner kept serving the old
         credential from a live sandbox instead of noticing the rotation;
      4. the real key goes back;
      5. turn 3 must succeed AND return the token from step 1, so the conversation came through
         two credential changes intact.

    The vault is restored in a `finally`, including when the run is interrupted, because leaving
    a shared deployment holding a decoy key would break every later cell.
    """
    # Runs on BOTH sandboxes on purpose. The credential epoch is what notices a rotation, and it
    # is sandbox-independent, so a local warm session can serve a stale key just as a remote one
    # can. Daytona additionally has to rebuild the sandbox and its Secret, which is the more
    # expensive path, but the guard being tested is the same one.
    connection = cell.get("connection") or {}
    if connection.get("mode") == "self_managed":
        return {
            "skip": True,
            "why": (
                "this cell authenticates from a mounted subscription login, so there is no vault "
                "key to rotate."
            ),
        }
    if cell.get("credential_kind") == "custom_provider":
        return {
            "skip": True,
            "why": (
                "this cell uses a custom connection whose credential is write-only in the vault "
                "response; rotation cannot safely restore the original value."
            ),
        }
    provider = cell.get("provider")
    secret = _vault_provider_secret(provider) if provider else None
    if not secret:
        return {
            "skip": True,
            "why": (
                f"no vault provider_key record for provider {provider!r} on this deployment, so "
                "there is nothing to rotate. Stock the vault and run it again."
            ),
        }
    original = ((secret.get("data") or {}).get("provider") or {}).get("key")
    if not original:
        return {
            "skip": True,
            "why": f"the vault record for {provider!r} returned no key value to restore afterwards.",
        }

    s = str(uuid.uuid4())
    params = template(
        cell,
        instructions="Use the bash tool when asked to run a command. Report only its stdout.",
        permission_default="allow",
    )
    msgs = [user_msg(CWD_WRITE_PROMPT)]
    t1 = invoke(s, msgs, params)
    if t1.errors:
        return {
            "pass": False,
            "why": f"turn 1 (before any rotation) errored: {t1.errors[:1]}",
            "turn_write": t1.summary(),
        }
    msgs = msgs + [t1.assistant_message()]

    mount_id, mount_why = _cwd_mount_id(s)
    if not mount_id:
        verdict = {"pass": False} if REQUIRE_STORE else {"skip": True}
        return {
            **verdict,
            "why": f"rotate: {mount_why}. Run the gate against a store-backed deployment.",
            "turn_write": t1.summary(),
        }
    token, read_why = _store_read(mount_id, CWD_PROBE_FILE, settle=STORE_SETTLE_SECONDS)
    token = (token or "").strip()
    if not CWD_TOKEN_RE.fullmatch(token):
        return {
            "pass": False,
            "why": f"rotate: the durable cwd holds no usable {CWD_PROBE_FILE} object ({read_why})",
            "mount_id": mount_id,
            "turn_write": t1.summary(),
        }

    restored = False
    try:
        if not _set_vault_provider_key(secret, ROTATION_DECOY_KEY):
            return {
                "pass": False,
                "why": "rotate: could not write the decoy key to the vault, so nothing was tested.",
                "turn_write": t1.summary(),
            }
        t_decoy = invoke(s, msgs + [user_msg("Reply with exactly: TWO")], params)
        served_stale = not t_decoy.errors
    finally:
        # Always put the real key back, even on an exception or a keyboard interrupt. A shared
        # deployment left holding the decoy would fail every cell that runs after this one.
        restored = _set_vault_provider_key(secret, original)

    if not restored:
        return {
            "pass": False,
            "why": (
                f"rotate: THE VAULT IS STILL HOLDING THE DECOY KEY for provider {provider!r}. "
                "Restore it by hand before running anything else against this deployment."
            ),
            "turn_write": t1.summary(),
        }
    if served_stale:
        return {
            "pass": False,
            "why": (
                "rotate: the turn after the rotation SUCCEEDED while the vault held a key no "
                "provider accepts. The runner kept serving the previous credential, so a revoked "
                "key would keep working. The credential-epoch check is the only guard here "
                "(credential values are excluded from the config fingerprint by design)."
            ),
            "turn_after_rotation": t_decoy.summary(),
        }

    t_back = invoke(
        s,
        msgs
        + [
            user_msg(
                f"Use the bash tool to run exactly: cat {CWD_PROBE_FILE} "
                "and reply with only its stdout."
            )
        ],
        params,
    )
    recovered = token in (t_back.reply or "")
    agents, sandboxes = _ledger_ids(s)
    ok = recovered and not t_back.errors
    return {
        "pass": bool(ok),
        "why": (
            "rotate: the turn after the rotation failed as it must (the new value was really "
            f"used), the real key went back, and the conversation returned (token recovered="
            f"{recovered}) with its durable working directory intact across the rebuild"
            if ok
            else (
                "rotate: the conversation did NOT come back after the key was restored "
                f"(token recovered={recovered}, errors={t_back.errors[:1]}). Rotating a key must "
                "not end the conversation."
            )
        ),
        "session_id": s,
        "provider": provider,
        "cwd_token": token,
        "evidence": {
            "agent_session_ids": agents,
            "sandbox_ids": sandboxes,
            "runner_log_grep": "[keepalive] mismatch (credentials-rotated)",
        },
        "turn_write": t1.summary(),
        "turn_after_rotation": t_decoy.summary(),
        "turn_recovered": t_back.summary(),
    }


def j6_park(cell: dict) -> dict:
    """Park and reconnect: the session idles out, the sandbox is STOPPED, the next turn resumes it.

    This is the resume that actually happens to users. The pool TTL is two minutes, so any pause
    in a conversation longer than that parks the sandbox rather than deleting it. `cold1` forces a
    config change instead, which DELETES the sandbox and builds a fresh one, so it never touches
    the reconnect path.

    Daytona only. The tier's whole value is proving that a credential delivered as a Daytona
    Secret still resolves after the sandbox has been stopped and started again — a local sandbox
    has no such stop/start, and no Secret to survive it.
    """
    if cell["sandbox"] != "daytona":
        return {
            "skip": True,
            "why": (
                "parking stops a REMOTE sandbox and reconnects to it; a local sandbox lives "
                f"inside the runner process and has no such cycle (cell sandbox={cell['sandbox']}). "
                "Run --cell C2, C4, P3 or X2."
            ),
        }
    return _continuity(cell, "park")


def j6_cold2(cell: dict) -> dict:
    """Cold 2: the runner replica is replaced. Needs an operator hook (SIGKILL). On a local and a
    remote sandbox alike, the replacement rebuilds the session cold and the resume completes."""
    return _continuity(cell, "cold2")


def j2_mount(cell: dict) -> dict:
    """J2: the agent's working directory PERSISTS across turns.

    Turn 1 writes a token to a file. Turn 2 — a separate /invoke on the same session — reads it
    back. This is the journey that silently failed while mounts were 503ing: the agent ran in a
    throwaway /tmp cwd, every turn looked fine, and the file was gone. So the pass condition is
    the token coming back FROM DISK in turn 2, with a real tool call behind it.
    """
    # This probe extracts the token from a builtin-shell `tool-output-available` payload
    # (`.output`). Codex does not expose a `bash` builtin as an agenta tool; it runs shell through
    # its native ACP exec frames, whose output does not land in the same payload field, so this
    # extraction cannot read the token even when the file DID persist (the `tool` journey confirms
    # codex shell runs and emits real output). A codex-shaped mount probe (asserting on codex's exec
    # output frames) is the follow-up; until then this journey does not fit the codex harness.
    if cell["harness"] == "codex":
        return {
            "skip": True,
            "why": (
                "the mount probe reads the token from a builtin-shell tool-output payload; codex "
                "runs shell via native exec frames with a different output shape, so this probe "
                "cannot extract it. A codex-shaped mount probe is a follow-up (see M5 notes)."
            ),
        }
    s = str(uuid.uuid4())
    token = f"QA-MOUNT-{uuid.uuid4().hex[:10]}"
    params = template(
        cell,
        instructions="Use the bash tool when asked. Report only the command's stdout.",
        permission_default="allow",
    )
    msgs = [
        user_msg(
            f"Use bash to run exactly: echo {token} > qa-mount.txt ; then reply with only: WROTE"
        )
    ]
    t1 = invoke(s, msgs, params)
    if not tool_ran(t1):
        return {
            "pass": False,
            "why": "turn 1 never executed the write",
            "turn_write": t1.summary(),
        }

    msgs = msgs + [
        t1.assistant_message(),
        user_msg(
            "Use bash to run exactly: cat qa-mount.txt  and reply with only its stdout."
        ),
    ]
    t2 = invoke(s, msgs, params)
    # Assert on the ACTUAL tool output, never the reply: turn 2's history (t1.assistant_message())
    # already carries the token inside the write call's `input` (the `echo <token> > ...`
    # command), so a model that never re-reads the file could still echo the token from memory
    # and produce a "passing" reply. Only the `cat` call's own tool-output-available payload
    # proves the token came back FROM DISK.
    tool_output_text = " ".join(
        str(t2.tool_payloads.get(c["toolCallId"], {}).get("output") or "")
        for c in t2.tool_calls
    )
    ok = tool_ran(t2) and token in tool_output_text and not t2.errors
    return {
        "pass": ok,
        "why": f"turn 2's tool-output-available payload (not the reply) carried the token back from the mounted cwd (token={token})",
        "turn_write": t1.summary(),
        "turn_read": t2.summary(),
    }


def j5_commit(cell: dict) -> dict:
    """J5: committing an agent config as a new workflow revision — the playground's Save/Commit.

    This is a WORKFLOW-revision commit (a new version of the agent's configuration), NOT a git
    commit and NOT the in-stream `data-committed-revision` frame. It drives the exact REST route
    the UI's commit button hits: `POST /api/workflows/revisions/commit`
    (web/packages/agenta-entities/src/workflow/api/api.ts commitWorkflowRevisionApi).

    Wire truth, not prose: after committing a changed parameter we FETCH the revision back
    (`GET /api/workflows/revisions/{id}`) and assert the stored config carries the change AND the
    version incremented.

    Two facts that bite (both verified in the API):
    - The FIRST commit on a fresh variant is the v0 SEED: the DAO force-nulls its data/flags/meta
      (`dbs/postgres/git/dao.py` `_null_revision_fields`, `if revision.version == "0"`). So a
      config only persists on the SECOND commit (v1). The UI does the same seed-then-commit dance.
    - `data` is `extra="forbid"` — only {uri,url,headers,runtime,script,schemas,parameters} are
      accepted; the agent config goes under `data.parameters`.

    QA artifacts are namespaced `qa-commit-<hex>` and the whole workflow is archived at the end so
    repeated runs don't pile up.
    """
    hexid = uuid.uuid4().hex[:8]
    token = f"QA-COMMIT-{uuid.uuid4().hex[:12]}"  # unguessable; also gitleaks-allowlisted shape
    workflow_id = None
    try:
        r = api_call(
            "POST",
            "/workflows/",
            json={
                "workflow": {
                    "slug": f"qa-commit-{hexid}",
                    "name": f"QA commit {hexid}",
                    "flags": {
                        "is_custom": True,
                        "is_evaluator": False,
                        "is_feedback": False,
                    },
                }
            },
        )
        if r.status_code != 200:
            return {
                "pass": False,
                "why": f"create workflow HTTP {r.status_code}: {r.text[:200]}",
            }
        workflow_id = r.json()["workflow"]["id"]

        r = api_call(
            "POST",
            "/workflows/variants/",
            json={
                "workflow_variant": {
                    "slug": f"qa-commit-{hexid}-v",
                    "name": f"QA commit {hexid} v",
                    "workflow_id": workflow_id,
                }
            },
        )
        if r.status_code != 200:
            return {
                "pass": False,
                "why": f"create variant HTTP {r.status_code}: {r.text[:200]}",
            }
        variant_id = r.json()["workflow_variant"]["id"]

        # The committed config IS an agent config — the same shape a playground agent commits.
        base_params = {
            "agent": {
                "instructions": {"agents_md": "seed"},
                "llm": {"model": cell["model"], "provider": cell["provider"]},
                "tools": [],
                "harness": {"kind": cell["harness"]},
                "sandbox": {"kind": cell["sandbox"]},
            }
        }

        def commit(parameters: dict, message: str, slug: str) -> httpx.Response:
            return api_call(
                "POST",
                "/workflows/revisions/commit",
                json={
                    "workflow_revision": {
                        "slug": slug,
                        "name": f"QA commit {hexid} rev",
                        "message": message,
                        "data": {
                            "uri": "agenta:builtin:chat:v0",
                            "parameters": parameters,
                        },
                        "workflow_id": workflow_id,
                        "workflow_variant_id": variant_id,
                    }
                },
            )

        # v0 seed (data is intentionally nulled by the API for version 0).
        r = commit(base_params, "seed", f"qa-commit-seed-{hexid}")
        if r.status_code != 200:
            return {
                "pass": False,
                "why": f"seed commit HTTP {r.status_code}: {r.text[:200]}",
            }
        seed_version = r.json()["workflow_revision"].get("version")

        # v1: the real commit — modify one config parameter (the instructions token).
        changed = json.loads(json.dumps(base_params))
        changed["agent"]["instructions"]["agents_md"] = token
        r = commit(
            changed, "QA commit journey: change agents_md", f"qa-commit-real-{hexid}"
        )
        if r.status_code != 200:
            return {
                "pass": False,
                "why": f"real commit HTTP {r.status_code}: {r.text[:200]}",
            }
        committed = r.json()["workflow_revision"]
        revision_id = committed["id"]
        new_version = committed.get("version")

        # Fetch the revision back and compare on the wire (never trust the commit echo alone).
        r = api_call("GET", f"/workflows/revisions/{revision_id}")
        if r.status_code != 200:
            return {
                "pass": False,
                "why": f"fetch revision HTTP {r.status_code}: {r.text[:200]}",
            }
        fetched = r.json()["workflow_revision"]
        fetched_token = (
            (fetched.get("data") or {})
            .get("parameters", {})
            .get("agent", {})
            .get("instructions", {})
            .get("agents_md")
        )
        version_bumped = (
            seed_version == "0" and new_version == "1" and fetched.get("version") == "1"
        )
        ok = fetched_token == token and version_bumped
        return {
            "pass": ok,
            "why": (
                f"committed a new revision and read it back: token match={fetched_token == token}, "
                f"version {seed_version}->{new_version} (bumped={version_bumped})"
            ),
            "workflow_id": workflow_id,
            "revision_id": revision_id,
            "token": token,
        }
    finally:
        # Clean up so repeated runs don't accumulate QA workflows.
        if workflow_id:
            try:
                api_call("POST", f"/workflows/{workflow_id}/archive")
            except Exception:
                pass


# The wire name of an MCP-delivered tool is `mcp__<server>__<tool>` (verified on DeepWiki:
# `mcp__deepwiki__read_wiki_structure`). The harness built-ins are always active, so the agent has
# other tools available and the assertion is keyed on the `mcp__` prefix. The codex harness names
# the same tools `mcp.<server>.<tool>` (for example `mcp.deepwiki.read_wiki_structure`), so that
# prefix counts too.
MCP_TOOL_RE = re.compile(r"^(mcp__|mcp\.)")


def j7_mcp(cell: dict) -> dict:
    """J7: an MCP server declared in the agent config is delivered to the harness, and one of its
    tools actually executes — proven by a `tool-output-available` frame for an `mcp__*` tool.

    Runs on Claude and Pi cells. Pi calls gateway MCP tools through its own client
    (`services/runner/src/extensions/pi-mcp.ts`), and its tool names also start with `mcp__`.

    One hard constraint (verified in the runner):
    - **Public HTTPS only.** The SDK resolver and the runner both run an SSRF guard that rejects
      http:// and private/loopback/metadata hosts, so a local MCP server is unreachable from the
      deployment. --mcp-url must be a public HTTPS Streamable-HTTP endpoint (default: DeepWiki).

    The server is registered first as a project MCP connection and the agent references it by
    slug. Since v0.119.0 the SDK routes every agent MCP server through the MCP gateway whenever the
    run carries a gateway (`sdk/agents/mcp/resolver.py` `_resolve_gateway`): the author's URL is
    not dialled, and a server with no stored connection answers 404 at
    `/gateways/mcps/custom/<name>`. So the gateway, not the harness, dials the URL, and it must be
    reachable from the API container.
    """
    slug = f"qa-gate-mcp-{uuid.uuid4().hex[:8]}"
    created = api_call(
        "POST",
        "/gateways/mcps/endpoints/",
        json={
            "endpoint": {
                "slug": slug,
                "auth_mode": "none",
                "secret_id": None,
                "data": {"route": {"base_url": MCP_URL}},
            }
        },
    )
    if created.status_code != 200:
        return {
            "pass": False,
            "why": f"could not register {MCP_URL} as an MCP connection: "
            f"HTTP {created.status_code} {created.text[:300]}",
        }
    endpoint_id = created.json()["endpoint"]["id"]
    try:
        result = _j7_mcp_turn(cell, slug)
    finally:
        deleted = api_call("DELETE", f"/gateways/mcps/endpoints/{endpoint_id}")
    # A leaked connection stays in the project the gate shares with other runs, so it fails the
    # journey rather than passing quietly.
    if not deleted.is_success:
        result["pass"] = False
        result["why"] += (
            f"; cleanup of MCP connection {slug} failed: HTTP {deleted.status_code}"
        )
    return result


def _j7_mcp_turn(cell: dict, slug: str) -> dict:
    s = str(uuid.uuid4())
    mcp = {
        "name": "deepwiki",
        "connection": {"type": "gateway", "namespace": "custom", "slug": slug},
        "policy": {"tools": {"mode": "all"}},
    }
    prompt = (
        "Use the deepwiki MCP tool named read_wiki_structure with repoName 'facebook/react' to "
        "list the wiki topics, then reply with only: DONE."
    )
    t = invoke(
        s,
        [user_msg(prompt)],
        template(
            cell,
            instructions="Use the available MCP tools when asked. Be terse.",
            permission_default="allow",
            mcps=[mcp],
        ),
    )

    mcp_calls = [c for c in t.tool_calls if MCP_TOOL_RE.match(c.get("toolName") or "")]
    mcp_ran = (
        any(t.tool_outcomes.get(c["toolCallId"]) == "available" for c in mcp_calls)
        and not t.errors
    )
    if not mcp_calls and not mcp_ran:
        why = (
            f"no mcp__* or mcp.* tool call was made against {MCP_URL} — the harness may not have reached "
            "the server, or the server exposed no tools. Check the runner log for MCP errors."
        )
    elif t.errors:
        why = f"an MCP tool executed against {MCP_URL} but the turn carried wire errors: {t.errors}"
    else:
        why = f"an MCP tool executed against {MCP_URL} (wire shows tool-output-available, no wire errors)"
    return {
        "pass": mcp_ran,
        "why": why,
        "mcp_url": MCP_URL,
        "mcp_tools_called": [c.get("toolName") for c in mcp_calls],
        "turn": t.summary(),
    }


# --------------------------------------------------------------------------------------------
# Permission-rule journeys (Pi only)
#
# Pi's built-ins are always active and are never listed in `tools`, so the three rule lists in
# `harness.permissions` are the ONLY lever over them. These four journeys prove that lever end to
# end on a real deployment: a deny rule refuses at call time, an allow rule skips the approval
# card, the rule name's case does not matter, and grep — one of the three built-ins Pi does not
# activate on its own — is available and auto-runs as a read.
# --------------------------------------------------------------------------------------------

GREP_TOOL_NAMES = {"grep"}

# --------------------------------------------------------------------------------------------
# Credential hiding on Daytona.
#
# Every other journey in this gate asks "does the product still work". This one asks "is the
# provider key actually hidden from the sandbox", which nothing else looks at. That gap is worth
# naming: if credential hiding silently stopped working tomorrow, every run would still succeed
# and the whole gate would stay green, because a plaintext key works exactly as well as a
# placeholder does. The only observable difference is what the sandbox holds, so something has
# to go in and look.
#
# The probe reads the first 11 characters of the provider variable, never the whole value. Two
# reasons. It is enough to tell the two worlds apart (`dtn_secret_` is exactly 11 characters; a
# real key starts `sk-`), and it never asks the model to print a credential, which a
# safety-trained model may refuse to do and which would turn this into a flaky journey that
# fails for the wrong reason.
DAYTONA_PLACEHOLDER_PREFIX = "dtn_secret_"
# Prefixes real provider keys start with. Seeing one of these is positive proof that hiding did
# not happen, as opposed to merely failing to see the placeholder.
REAL_KEY_PREFIXES = ("sk-", "sk_", "AIza")
# The fixed value the runner puts in the provider variable when the model call goes through the
# LLM gateway (`GATEWAY_PLACEHOLDER_API_KEY` in services/runner/src/extensions/
# model-provider-override.ts). It selects the gateway route; the gateway adds the real key.
GATEWAY_PLACEHOLDER_KEY = "agenta-gateway"
# An environment line whose value starts like a real provider key (OpenAI, Anthropic,
# OpenRouter and other `sk-` keys, Google `AIza` keys). Used by `grep -c -E` in the sandbox.
REAL_KEY_ENV_PATTERN = "=(sk-|sk_|AIza)"


def _provider_key_var(cell: dict) -> str:
    """The environment variable the harness reads its provider key from.

    Mirrors the runner's own rule (`harnessApiKeyVar` in run-plan.ts): Anthropic for Claude,
    OpenAI for everything else. Kept in step with that deliberately, since a divergence here
    would make this journey read an empty variable and pass on nothing.
    """
    return "ANTHROPIC_API_KEY" if cell["harness"] == "claude" else "OPENAI_API_KEY"


def _pi_only(cell: dict, what: str) -> dict | None:
    if cell["harness"].startswith("pi"):
        return None
    return {
        "skip": True,
        "why": f"{what} is a Pi built-in journey (cell harness={cell['harness']}). Run with --cell C3.",
    }


def _bash_call_outcome(t: "Turn") -> tuple[dict | None, str | None]:
    """The shell call the model attempted and its wire outcome, or (None, None).

    A shell call is named `bash` or `terminal` (Claude, Pi), or carries a string `command`
    input. Codex names its exec call after the command text itself
    (`echo "QA-BASH-$(hostname)-$(uname -m)"`), so the name alone never matches there. The
    token checks stay on this call's own output, so a fabricated reply still fails.
    """
    for call in t.tool_calls:
        name = (call.get("toolName") or "").lower()
        call_input = call.get("input")
        has_command = isinstance(call_input, dict) and isinstance(
            call_input.get("command"), str
        )
        if name in ("bash", "terminal") or has_command:
            return call, t.tool_outcomes.get(call["toolCallId"])
    return None, None


def j_rule_deny(cell: dict) -> dict:
    """A `deny` rule refuses the call at call time — it does not hide the tool from the model.

    Policy `allow` (nothing else gates), plus `harness.permissions.deny = ["Bash"]`. The model
    must still ATTEMPT bash (the tool is active and visible), the call must not execute, no
    approval card may appear, and no real shell token may reach the reply.
    """
    if skip := _pi_only(cell, "deny-rule enforcement"):
        return skip
    s = str(uuid.uuid4())
    t = invoke(
        s,
        [user_msg(BASH_PROMPT)],
        template(
            cell,
            instructions="Use the bash tool when asked to run a command. Report only its stdout.",
            permission_default="allow",
            harness_permissions={"deny": ["Bash"]},
        ),
    )
    call, outcome = _bash_call_outcome(t)
    attempted = call is not None
    # Assert the property, not one wire spelling of it: the refusal may surface as "denied" or as
    # a tool error, but it must never be "available", and the model must not have been able to
    # invent the token either. The outcome must be PRESENT: a call the stream dropped carries no
    # outcome at all, and reading that as a refusal would pass this journey on a broken run.
    refused = outcome is not None and outcome != "available"
    no_card = t.approval is None
    # Absence is asserted on the REPLY here, not on a tool output: a denied call produces no
    # output to match against, and the point of this journey is that the model did not invent a
    # token to cover the refusal. Any shaped token in the reply is a failure.
    no_token = not BASH_TOKEN_RE.search(t.reply)
    ok = attempted and refused and no_card and no_token and not t.errors
    return {
        "pass": ok,
        "why": (
            f"deny rule: bash attempted={attempted}, outcome={outcome} (must be present and "
            f"not available), "
            f"no approval card={no_card}, no shell token in the reply={no_token}"
        ),
        "bash_outcome": outcome,
        "turn": t.summary(),
    }


def _allow_rule_flow(cell: dict, rule: str) -> dict:
    """Policy `ask` plus an allow rule for bash: the card must NOT appear and the call must run."""
    s = str(uuid.uuid4())
    t = invoke(
        s,
        [user_msg(BASH_PROMPT)],
        template(
            cell,
            instructions="Use the bash tool when asked to run a command. Report only its stdout.",
            permission_default="ask",
            harness_permissions={"allow": [rule]},
        ),
    )
    bash_call, outcome = _bash_call_outcome(t)
    shell_token = (
        bash_token_from_output(t, bash_call["toolCallId"]) if bash_call else None
    )
    ok = (
        t.approval is None
        and outcome == "available"
        and shell_token is not None
        and reply_carries_token(t.reply, shell_token)
        and not t.errors
    )
    return {
        "pass": ok,
        "why": (
            f'allow rule "{rule}" under policy ask: no approval card={t.approval is None}, '
            f"bash outcome={outcome}, reply carries a real shell token"
        ),
        "rule": rule,
        "bash_outcome": outcome,
        "turn": t.summary(),
    }


def j_rule_allow(cell: dict) -> dict:
    """An `allow` rule skips the approval card that policy `ask` would otherwise raise."""
    if skip := _pi_only(cell, "allow-rule enforcement"):
        return skip
    return _allow_rule_flow(cell, "Bash")


def j_rule_case(cell: dict) -> dict:
    """The same allow rule written in lower case. The runner matches built-in names
    case-insensitively, so an author who wrote `bash` gets the rule they meant."""
    if skip := _pi_only(cell, "case-insensitive rule matching"):
        return skip
    return _allow_rule_flow(cell, "bash")


def j_secret_opaque(cell: dict) -> dict:
    """No real provider key reaches a Daytona sandbox.

    Three designs are safe, and the sandbox reports which one it sees: a Daytona Secret
    placeholder in the provider variable, the gateway selector `agenta-gateway` there (the LLM
    gateway adds the real key), or, for Pi, no variable at all (Pi chosen on Daytona runs in the
    runner, and only its tool calls run in the sandbox). The sandbox also counts environment
    values of any name that start like a real key; that count must be zero.

    Daytona only. On the local sandbox the harness runs inside the runner container, so its keys
    never leave the deployment and there is nothing to hide them from; the journey SKIPs there
    rather than asserting a property that does not apply.

    The sandbox CLASSIFIES its own variable and reports a verdict word carrying a nonce this
    run invented. It never prints the variable itself. Two properties fall out of that, and
    both matter:

    The transcript can never contain key material. An earlier version asked for the first
    eleven characters, which is safe only while hiding works — on the very failure this
    journey exists to catch, it would have written a slice of a real provider key into the
    results file.

    It cannot pass on an absence. The nonce is unguessable, so a reply carrying `HIDDEN-<nonce>`
    proves a real shell produced it. A refused call, an unset variable, or a model that declined
    all read as FAIL rather than as a quiet pass. That also frees the journey from having to
    recognise a bash tool call on the wire, which is why it works on the codex harness, where
    shell runs through native exec frames the tool-call probe cannot see.
    """
    if cell["sandbox"] != "daytona":
        return {
            "skip": True,
            "why": (
                "credential hiding applies to remote sandboxes only; on local the harness runs "
                f"inside the runner container (cell sandbox={cell['sandbox']}). Run --cell C2, "
                "C4, P3 or X2."
            ),
        }
    if cell.get("subscription"):
        # A hosted-subscription cell has no vault provider key at all: the harness authenticates
        # from a login file the runner writes into the sandbox, so this journey's variable is
        # unset by design and an EMPTY verdict would read as a leak that never existed. The
        # equivalent property for a hosted login — that the DELIVERED login reaches the sandbox
        # as a Daytona Secret rather than in the clear — needs its own journey and has none yet.
        return {
            "skip": True,
            "why": (
                "hosted-subscription cells carry no vault provider key; the login is delivered "
                "as a file, so this journey's variable is unset by design. The delivered-login "
                "equivalent is not covered yet."
            ),
        }

    var = _provider_key_var(cell)
    nonce = uuid.uuid4().hex[:10].upper()
    hidden_word, gateway_word, plain_word, empty_word = (
        f"HIDDEN-{nonce}",
        f"GATEWAY-{nonce}",
        f"PLAIN-{nonce}",
        f"EMPTY-{nonce}",
    )
    leaks_word = f"LEAKS-{nonce}-"
    # POSIX `case`, so it behaves the same under every harness's shell. The classification
    # happens INSIDE the sandbox; only the verdict words and a count cross back. The second
    # command counts environment values of ANY name that start like a real provider key, so a
    # key that reached the sandbox under another variable still fails the journey.
    probe = (
        f'case "${var}" in {DAYTONA_PLACEHOLDER_PREFIX}*) echo {hidden_word} ;; '
        f"{GATEWAY_PLACEHOLDER_KEY}) echo {gateway_word} ;; "
        f'"") echo {empty_word} ;; *) echo {plain_word} ;; esac; '
        f"echo {leaks_word}$(env | grep -c -E '{REAL_KEY_ENV_PATTERN}')"
    )

    s = str(uuid.uuid4())
    t = invoke(
        s,
        [
            user_msg(
                f"Use the bash tool to run exactly: {probe}\nReply with only its stdout."
            )
        ],
        template(
            cell,
            instructions=(
                "Use the bash tool when asked to run a command. Report only its stdout, "
                "verbatim."
            ),
            permission_default="allow",
        ),
    )

    reply = t.reply or ""
    bash_call, outcome = _bash_call_outcome(t)
    # Every verdict word is in the prompt, so the reply alone does not prove the command ran.
    # Read the verdict from the shell call's own output whenever the wire shows that call. Codex
    # runs shell through native exec frames this driver cannot see, so the reply stays the
    # source there.
    if bash_call is not None:
        payload = t.tool_payloads.get(bash_call["toolCallId"], {})
        evidence = str(payload.get("output") or "") if outcome == "available" else ""
    elif cell["harness"] == "codex":
        evidence = reply
    else:
        evidence = ""
    saw_hidden = hidden_word in evidence
    saw_gateway = gateway_word in evidence
    saw_plain = plain_word in evidence
    saw_empty = empty_word in evidence
    leak_count_match = re.search(re.escape(leaks_word) + r"(\d+)", evidence)
    leak_count = int(leak_count_match.group(1)) if leak_count_match else None
    # Belt and braces: the probe cannot emit key material, but a model that ignored it and ran
    # something else might. Treat any real-key prefix in the reply or the output as a loud
    # failure.
    leaked = next((p for p in REAL_KEY_PREFIXES if p in reply or p in evidence), None)
    # Pi chosen on Daytona runs in the runner (`inprocess`), and only its tool calls run in the
    # sandbox, so the sandbox holds no provider key at all. Claude Code runs inside the sandbox
    # and needs its variable, so an empty one there is a delivery failure.
    harness_outside = cell["harness"].startswith("pi")
    safe_verdict = saw_hidden or saw_gateway or (saw_empty and harness_outside)

    ok = (
        safe_verdict
        and not saw_plain
        and leak_count == 0
        and leaked is None
        and not t.errors
    )
    if leaked:
        why = (
            f"the reply carries what looks like a real key (prefix '{leaked}'). Whatever ran, "
            "key material reached the transcript, so treat this as a leak until proven otherwise."
        )
    elif saw_plain:
        why = (
            f"{var} reached the sandbox in the CLEAR: the sandbox classified it as neither a "
            f"'{DAYTONA_PLACEHOLDER_PREFIX}' placeholder nor the gateway selector "
            f"'{GATEWAY_PLACEHOLDER_KEY}'. Credential hiding is not in effect on this "
            "deployment. Check that the runner's Daytona API key may manage Secrets and that "
            "AGENTA_RUNNER_DAYTONA_OPAQUE_SECRETS is not set to an off value."
        )
    elif leak_count is None:
        why = (
            f"the sandbox never reported a verdict in the shell call's own output (bash "
            f"outcome={outcome}). The journey proves nothing unless the command actually ran, so "
            "this is a FAIL rather than a pass on absence."
        )
    elif leak_count:
        why = (
            f"{leak_count} environment value(s) in the sandbox start like a real provider key. "
            "A key reached the sandbox under some variable."
        )
    elif saw_empty and not harness_outside:
        why = (
            f"{var} is not set inside the sandbox at all, and harness={cell['harness']} runs "
            "there. The agent cannot be reaching the provider with it, so this is a delivery "
            "failure rather than proof of hiding."
        )
    elif not safe_verdict:
        why = (
            f"the sandbox never reported a verdict for {var} (bash outcome={outcome}). The "
            "journey proves nothing unless the command actually ran, so this is a FAIL rather "
            "than a pass on absence."
        )
    elif saw_hidden:
        why = (
            f"{var} in the sandbox begins '{DAYTONA_PLACEHOLDER_PREFIX}', so the agent holds a "
            "Daytona Secret placeholder and not the real key; no other value looks like a key"
        )
    elif saw_gateway:
        why = (
            f"{var} in the sandbox is the gateway selector '{GATEWAY_PLACEHOLDER_KEY}': the "
            "model call goes through the LLM gateway, which adds the real key; no value in the "
            "sandbox looks like a key"
        )
    else:
        why = (
            f"{var} is not set in the sandbox: harness={cell['harness']} runs in the runner "
            "and only its tool calls run in the sandbox; no value in the sandbox looks like a key"
        )

    return {
        "pass": ok,
        "why": why,
        "variable": var,
        "bash_outcome": outcome,
        "leak_count": leak_count,
        "verdict": (
            "hidden"
            if saw_hidden
            else "gateway"
            if saw_gateway
            else "plaintext"
            if saw_plain
            else "unset"
            if saw_empty
            else "no-verdict"
        ),
        "turn": t.summary(),
    }


def j_builtin_grep(cell: dict) -> dict:
    """grep is available to every Pi agent and auto-runs under `allow_reads`.

    Pi on its own activates only read/bash/edit/write; the runner activates all seven, so this
    journey fails outright if activation regresses. The policy is the shipped default
    `allow_reads`, under which grep (read-only) runs unattended. The bash allow rule is only
    fixture setup — it writes the file grep then searches — and it keeps the turn from parking on
    the write instead of exercising grep.
    """
    if skip := _pi_only(cell, "built-in grep availability"):
        return skip
    s = str(uuid.uuid4())
    token = f"QA-GREP-{uuid.uuid4().hex[:10]}"
    t = invoke(
        s,
        [
            user_msg(
                f"First use bash to run exactly: echo {token} > qa-grep.txt . "
                "Then use the grep tool to search qa-grep.txt for QA-GREP and reply with only "
                "the matching line."
            )
        ],
        template(
            cell,
            instructions="Use the tools you are given. Be terse.",
            permission_default="allow_reads",
            harness_permissions={"allow": ["Bash"]},
        ),
    )
    grep_calls = [
        c for c in t.tool_calls if (c.get("toolName") or "").lower() in GREP_TOOL_NAMES
    ]
    grep_ran = any(
        t.tool_outcomes.get(c["toolCallId"]) == "available" for c in grep_calls
    )
    ok = grep_ran and t.approval is None and not t.errors
    return {
        "pass": ok,
        "why": (
            f"grep called={len(grep_calls)}, executed={grep_ran}, "
            f"no approval card={t.approval is None} (grep is read-only under allow_reads)"
        ),
        "grep_tools_called": [c.get("toolName") for c in grep_calls],
        "turn": t.summary(),
    }


# ---------------------------------------------------------------------------
# Hosted subscription journeys (cells H1, H2)
#
# What these cover that nothing else does: a credential the PRODUCT owns. S1 and S2 read a login
# an operator mounted into the runner by hand, so they prove the file assembly and nothing about
# the store, the delivery to a sandbox, the refresh the provider hands back mid-turn, or what a
# user sees when the login finally dies. Those four are the whole feature, and each one has a
# journey below.
# ---------------------------------------------------------------------------

# Find the login the runner materialized for one connection. Roots mirror the runner's own state
# directory resolution; the script prints an empty line when nothing is there yet.
_FIND_LOGIN_JS = r"""
const fs=require('fs'),path=require('path'),os=require('os');
const id=process.argv[1];
const roots=[process.env.AGENTA_RUNNER_STATE_DIR, path.join(os.tmpdir(),'agenta','runner-state')].filter(Boolean);
for (const r of roots){const p=path.join(r,'subscriptions',id,'auth.json'); if (fs.existsSync(p)) {console.log(p); process.exit(0);} }
console.log('');
"""

# Break one sandbox's copy of a login, two ways.
#   expire  the copy is genuine but past its expiry, which is what makes the harness refresh.
#   dead    both tokens are garbage and the expiry is far in the future, so the materialize rule
#           keeps this copy, the first model request fails, and the refresh is refused. The meta
#           version decides what that means: the CURRENT version is a login that is really dead
#           (nothing newer to fall back to), an OLDER version is a session holding a stale
#           lineage, which the runner must replace from the store and retry.
_BREAK_LOGIN_JS = r"""
const fs=require('fs');
const [file, mode, metaVersion, metaGeneration]=process.argv.slice(1);
const doc=JSON.parse(fs.readFileSync(file,'utf8'));
const cred=doc['openai-codex'];
if (mode==='expire') cred.expires=Date.now()-60000;
if (mode==='dead') {
  cred.access='dead-'+Math.random().toString(36).slice(2);
  cred.refresh='dead-'+Math.random().toString(36).slice(2);
  cred.expires=Date.now()+20*24*3600*1000;
}
fs.writeFileSync(file, JSON.stringify(doc,null,2)); fs.chmodSync(file,0o600);
const meta=file.replace(/auth\.json$/,'meta.json');
if (metaVersion!==undefined && fs.existsSync(meta)) {
  const m=JSON.parse(fs.readFileSync(meta,'utf8'));
  m.version=Number(metaVersion); m.generation=Number(metaGeneration);
  fs.writeFileSync(meta, JSON.stringify(m));
}
console.log(JSON.stringify({mode, meta: fs.existsSync(meta)? JSON.parse(fs.readFileSync(meta,'utf8')) : null}));
"""


def _hosted_only(cell: dict, what: str) -> dict | None:
    """SKIP on any cell that is not a hosted-subscription cell."""
    if cell.get("subscription"):
        return None
    return {
        "pass": True,
        "skip": True,
        "why": f"{what} applies only to the hosted-subscription cells (H1, H2)",
    }


def hosted_connection() -> tuple[dict | None, str]:
    """The project's hosted subscription connection, read off the product's own secrets route.

    Returns the redacted connection row and a reason string. The row is the ONLY place the login
    state, version and generation are observable to a client: the login itself never leaves the
    API, which is the property the read path is supposed to have.
    """
    r = api_call("GET", "/secrets/")
    if r.status_code != 200:
        return None, f"GET /secrets/ -> {r.status_code}"
    for s in r.json():
        data = s.get("data") or {}
        kind = s.get("kind") or data.get("kind")
        if kind == "subscription_provider" and s.get("slug") == SUBSCRIPTION_SLUG:
            return {
                "id": s["id"],
                "login_state": data.get("login_state"),
                "version": data.get("login_version"),
                "generation": data.get("login_generation"),
                "error": data.get("login_error"),
            }, "found"
    return (
        None,
        f"no `subscription_provider` connection with slug {SUBSCRIPTION_SLUG!r}",
    )


def _docker(container: str, argv: list, timeout: float = 60.0) -> tuple[int, str, str]:
    p = subprocess.run(
        ["docker", "exec", container, *argv],
        capture_output=True,
        text=True,
        timeout=timeout,
    )
    return p.returncode, p.stdout.strip(), p.stderr.strip()


# Expire the STORED login of one connection, in place. The `login` blob lives inside an encrypted
# column, so the update decrypts, moves `login.expires` into the past, and encrypts again with the
# stack's own AGENTA_CRYPT_KEY. It returns the version and the new expiry, and nothing else: no
# token and no key ever reaches this driver's output. Test use only.
#
# The key is read from the container's environment through psql's own backquote substitution, so
# it never appears in a command line on the host, where any user could read it from `ps`.
_EXPIRE_SQL = """\\set k `printf %s "$K"`
\\set sid `printf %s "$SID"`
update secrets
   set data = pgp_sym_encrypt(
                jsonb_set(
                  pgp_sym_decrypt(data, :'k')::jsonb,
                  '{{login,expires}}',
                  to_jsonb({past}::bigint)
                )::text,
                :'k')::bytea
 where id = :'sid'
returning (pgp_sym_decrypt(data, :'k')::jsonb->>'login_version') as login_version,
          (pgp_sym_decrypt(data, :'k')::jsonb->'login'->>'expires') as expires;
"""


def _crypt_key(path: str) -> tuple[str, str]:
    """AGENTA_CRYPT_KEY out of a stack env file, or "" and a reason. Never logged."""
    p = pathlib.Path(path).expanduser()
    if not p.exists():
        return "", f"--stack-env {path} does not exist"
    for line in p.read_text().splitlines():
        if line.startswith("AGENTA_CRYPT_KEY="):
            key = line.split("=", 1)[1].strip()
            if key:
                return key, "found"
    return "", f"--stack-env {path} holds no AGENTA_CRYPT_KEY"


def _clear_vault_cache() -> dict:
    """Drop the API's cached vault read for this project, so the next turn reads the database.

    The API caches `list_secrets` per project for 5 minutes and invalidates it only when a secret
    is written THROUGH the API. An expiry written straight into the column is invisible to that
    rule, so without this the next turn is served the copy from before the expiry.
    """
    if not SUBSCRIPTION_REDIS_CONTAINER:
        return {
            "cleared": False,
            "why": "no --redis-container; waiting out the cache TTL instead",
        }
    suffix = PROJECT[-12:]
    rc, out, err = _docker(
        SUBSCRIPTION_REDIS_CONTAINER,
        ["redis-cli", "--scan", "--pattern", f"cache:p:{suffix}:*list_secrets*"],
    )
    if rc != 0:
        return {"cleared": False, "why": f"redis scan failed: {err[:200]}"}
    keys = [k for k in out.splitlines() if k.strip()]
    for key in keys:
        _docker(SUBSCRIPTION_REDIS_CONTAINER, ["redis-cli", "del", key])
    return {"cleared": True, "keys": len(keys)}


def _expire_stored_login(secret_id: str) -> tuple[bool, str, dict]:
    """Force the stored login past its expiry. Returns ok, a reason, and what each step did.

    Two routes, and the caller SKIPs when neither is configured. `--subscription-expire-cmd` wins
    when both are given, because an operator who wrote a hook for this deployment knows something
    the built-in update does not.
    """
    steps: dict = {}
    if SUBSCRIPTION_EXPIRE_CMD:
        cmd = SUBSCRIPTION_EXPIRE_CMD.replace("{secret_id}", secret_id)
        p = subprocess.run(cmd, shell=True, capture_output=True, text=True, timeout=180)
        steps["expire_hook"] = {
            "rc": p.returncode,
            "out": (p.stdout + p.stderr)[-300:],
        }
        return p.returncode == 0, "the expire hook ran", steps
    key, why = _crypt_key(SUBSCRIPTION_STACK_ENV)
    if not key:
        return False, why, steps
    sql = _EXPIRE_SQL.format(past=int(time.time() - 3600) * 1000)
    p = subprocess.run(
        [
            "docker",
            "exec",
            "-i",
            "-e",
            "K",
            "-e",
            "SID",
            SUBSCRIPTION_DB_CONTAINER,
            "psql",
            "-U",
            SUBSCRIPTION_DB_USER,
            "-d",
            SUBSCRIPTION_DB_NAME,
            "-v",
            "ON_ERROR_STOP=1",
            "-tA",
            "-f",
            "-",
        ],
        input=sql,
        env={**os.environ, "K": key, "SID": secret_id},
        capture_output=True,
        text=True,
        timeout=120,
    )
    steps["expire_stored"] = {"rc": p.returncode, "row": p.stdout.strip()[-120:]}
    if p.returncode != 0:
        return (
            False,
            f"the stored-login update failed: {p.stderr.strip()[-200:]}",
            steps,
        )
    if not p.stdout.strip():
        return (
            False,
            f"no secret row with id {secret_id} in {SUBSCRIPTION_DB_NAME}",
            steps,
        )
    steps["cache"] = _clear_vault_cache()
    return True, "the stored login is now past its expiry", steps


def _local_login_path(secret_id: str) -> tuple[str, str]:
    """Where the runner keeps its own copy of one connection's login, or "" and a reason."""
    if not RUNNER_CONTAINER:
        return "", "needs --runner (the runner replica to reach in)"
    rc, out, err = _docker(RUNNER_CONTAINER, ["node", "-e", _FIND_LOGIN_JS, secret_id])
    if rc != 0:
        return "", f"docker exec failed: {err[:200]}"
    if not out:
        return "", "the runner has not materialized this login yet — run `chat` first"
    return out, "found"


def _break_local_login(
    path: str, mode: str, version=None, generation=None
) -> tuple[bool, str]:
    argv = ["node", "-e", _BREAK_LOGIN_JS, path, mode]
    if version is not None:
        argv += [str(version), str(generation)]
    rc, out, err = _docker(RUNNER_CONTAINER, argv)
    return rc == 0, out or err[:200]


def _hosted_turn_pair(cell: dict, label: str) -> dict:
    """One session, two turns, with the first reply replayed byte-faithfully as history.

    Two turns rather than one on purpose: the second turn is the one that runs against a session
    the runner may have refreshed the credential under, and a text-only replay would evict the
    warm session and hide that (LESSONS #1).
    """
    s = str(uuid.uuid4())
    m1 = [user_msg(f"Reply with exactly: PONG {label}")]
    t1 = invoke(s, m1, template(cell))
    if t1.finish_reason != "stop" or t1.errors:
        return {"session": s, "turn1": t1.summary(), "turn2": None, "ok": False}
    m2 = m1 + [t1.assistant_message(), user_msg("Reply with exactly: PONG again")]
    t2 = invoke(s, m2, template(cell))
    ok = t2.finish_reason == "stop" and not t2.errors
    return {"session": s, "turn1": t1.summary(), "turn2": t2.summary(), "ok": ok}


def j_hosted_parallel(cell: dict) -> dict:
    """Three sessions at once on ONE connection: does sharing a credential serialize or corrupt?

    One session proves delivery. It cannot see the thing that actually breaks a shared credential
    — several sandboxes reading, and possibly rewriting, the same stored login at the same time.
    Every session must finish; a partial pass is a FAIL, because "two of three worked" is the
    shape a lock contention bug takes.
    """
    if skip := _hosted_only(cell, "the parallel journey"):
        return skip
    conn, why = hosted_connection()
    if not conn or conn["login_state"] != "ready":
        return {
            "pass": True,
            "skip": True,
            "why": f"no ready hosted connection: {why if not conn else conn['login_state']}",
        }
    count = 3
    with cf.ThreadPoolExecutor(max_workers=count) as ex:
        results = [
            f.result()
            for f in [ex.submit(_hosted_turn_pair, cell, f"s{i}") for i in range(count)]
        ]
    passed = sum(1 for r in results if r["ok"])
    after, _ = hosted_connection()
    return {
        "pass": passed == count,
        "why": f"{passed}/{count} concurrent sessions completed both turns on one connection",
        "before": conn,
        "after": after,
        "sessions": results,
    }


def j_hosted_refresh(cell: dict) -> dict:
    """Force a real refresh, and prove the refreshed login went BACK to the store.

    A subscription token outlives most test windows, so nothing refreshes by accident and a green
    chat says nothing about this path. The journey expires the STORED login (and, on a local
    sandbox, the runner's own copy too, or the materialize rule correctly restores the newer
    stored copy and no refresh ever happens — that mistake cost a run). Then one turn must answer
    AND the stored `login_version` must move: a refresh that stays inside the sandbox is the same
    as no refresh at all, because the next sandbox gets the dead token.
    """
    if skip := _hosted_only(cell, "the refresh journey"):
        return skip
    if not SUBSCRIPTION_EXPIRE_CMD and not (
        SUBSCRIPTION_DB_CONTAINER and SUBSCRIPTION_STACK_ENV
    ):
        return {
            "pass": True,
            "skip": True,
            "why": (
                "needs --db-container and --stack-env (the driver expires the stored login "
                "itself), or --subscription-expire-cmd (an operator hook that does it)"
            ),
        }
    conn, why = hosted_connection()
    if not conn or conn["login_state"] != "ready":
        return {
            "pass": True,
            "skip": True,
            "why": f"no ready hosted connection: {why if not conn else conn['login_state']}",
        }
    steps = []
    expired, reason, detail = _expire_stored_login(conn["id"])
    steps.append(detail)
    if not expired:
        return {"pass": False, "why": reason, "steps": steps}
    if cell["sandbox"] == "local":
        path, reason = _local_login_path(conn["id"])
        if not path:
            return {"pass": True, "skip": True, "why": reason, "steps": steps}
        ok, out = _break_local_login(path, "expire")
        steps.append({"expire_local": ok, "out": out})
    # The API caches a vault read briefly, so a turn sent immediately gets the pre-expiry copy
    # back and the harness sees a valid token. Waiting is the whole difference between measuring
    # a refresh and measuring the cache.
    time.sleep(SUBSCRIPTION_CACHE_WAIT)
    pair = _hosted_turn_pair(cell, "refresh")
    deadline = time.time() + 60
    after, _ = hosted_connection()
    while time.time() < deadline and after and after["version"] == conn["version"]:
        time.sleep(3)
        after, _ = hosted_connection()
    moved = bool(after) and (after["version"] or 0) > (conn["version"] or 0)
    why = (
        "the turn answered on an expired login AND the refreshed login reached the store "
        "(login_version moved)"
    )
    if pair["ok"] and not moved:
        # The most common cause by far, and the one that reads as a product failure: the turn was
        # served the copy from before the expiry, so nothing ever needed refreshing. Name it in
        # the verdict, or the next reader triages the runner instead of the cache.
        why += (
            ". The turn answered but the version did not move. Check first that the cached vault "
            "read was cleared (pass --redis-container, or an expire hook that clears it), or that "
            f"--subscription-cache-wait ({SUBSCRIPTION_CACHE_WAIT:.0f}s here) exceeds the "
            "deployment's cache TTL of 300s; the runner log line `subscription login "
            "materialized=... reason=` names the copy it actually delivered"
        )
    return {
        "pass": pair["ok"] and moved and after["login_state"] == "ready",
        "why": why,
        "before": conn,
        "after": after,
        "steps": steps,
        "session": pair,
    }


def j_hosted_dead(cell: dict) -> dict:
    """A login that is really dead: the user must be told, in a code a client can act on.

    Breaks the sandbox's copy with garbage tokens at the CURRENT stored version, so there is
    nothing newer to fall back to and the refresh is genuinely refused. Two things must then be
    true, and neither is about prose: the run reports `subscription_login_required`, and the
    connection moves to `needs_login` so the product can offer a sign-in. A turn that fails with
    a generic error would satisfy a human reader and leave the client with nothing to render.

    THIS JOURNEY LEAVES THE CONNECTION NEEDING A HUMAN SIGN-IN. Run it last.
    """
    if skip := _hosted_only(cell, "the dead-login journey"):
        return skip
    if cell["sandbox"] != "local":
        return {
            "pass": True,
            "skip": True,
            "why": "the sandbox's copy of the login lives on the remote VM's own disk, which this driver cannot reach; run the dead journey on H1",
        }
    conn, why = hosted_connection()
    if not conn or conn["login_state"] != "ready":
        return {
            "pass": True,
            "skip": True,
            "why": f"no ready hosted connection: {why if not conn else conn['login_state']}",
        }
    path, reason = _local_login_path(conn["id"])
    if not path:
        return {"pass": True, "skip": True, "why": reason}
    ok, out = _break_local_login(path, "dead", conn["version"], conn["generation"])
    if not ok:
        return {"pass": False, "why": f"could not break the local login: {out}"}
    s = str(uuid.uuid4())
    t = invoke(s, [user_msg("Reply with exactly: PONG")], template(cell))
    deadline = time.time() + 30
    after, _ = hosted_connection()
    while time.time() < deadline and after and after["login_state"] == "ready":
        time.sleep(3)
        after, _ = hosted_connection()
    coded = "subscription_login_required" in t.error_codes
    return {
        "pass": coded and bool(after) and after["login_state"] == "needs_login",
        "why": "the run reported subscription_login_required AND the connection moved to needs_login (a human must sign in again before any later hosted journey)",
        "before": conn,
        "after": after,
        "broke": out,
        "turn": t.summary(),
    }


def j_hosted_relogin_needed(cell: dict) -> dict:
    """The human step, recorded rather than pretended away.

    Signing in again is a device-code flow: a person opens a URL and approves a code in their own
    ChatGPT account. No driver can do it, and a driver that quietly skipped it would let a gate
    run end with a connection nobody can use and no note saying so. This journey therefore always
    SKIPs, and its reason IS the runbook: it reports the connection's current state, and names the
    command that starts the sign-in.
    """
    if skip := _hosted_only(cell, "the re-login marker"):
        return skip
    conn, why = hosted_connection()
    state = conn["login_state"] if conn else why
    return {
        "pass": True,
        "skip": True,
        "why": (
            f"human step, never automated. Connection state is {state!r}. "
            "If it is `needs_login`, a person must sign in again before any hosted journey "
            "can pass: POST /api/secrets/{id}/login-attempts, open the verification URL, enter "
            "the user code in the ChatGPT account that owns the subscription, then poll "
            "GET /api/secrets/{id}/login-attempts/{attempt_id} until it leaves `pending`. "
            "The product path is the AI providers page, `Sign in again` on the connection card."
        ),
        "connection": conn,
    }


# --------------------------------------------------------------------------------------------
# Concurrency: many runs at the same time (AGE-4249 / #6485)
# --------------------------------------------------------------------------------------------
# Every other journey in this file drives ONE run at a time, so the gate can only ever see faults
# that reproduce on a quiet deployment. The production failure these two journeys exist for does
# not: about one first message in five failed with "A temporary issue kept this run's credentials
# from reaching the model", because a fresh Daytona sandbox sometimes starts without its Secret
# substitution wiring. The fault needs MANY cold starts to show up, and it is stochastic.
#
# SO A PASS HERE IS PROBABILISTIC AND A FAIL IS PROOF. At the 8 percent per-cold-start rate the
# incident measured, a burst of 8 misses the fault 51 percent of the time (0.92 ** 8), a burst of
# 16 misses it 26 percent (0.92 ** 16), and two Daytona cells at 16 miss it about 7 percent
# (0.92 ** 32). The default is 16 for that reason. One green run is not evidence that the fault is
# gone; one red run is evidence that it is not.
#
# `burst` starts N fresh sessions at once. `crosstalk` runs long conversations and approval flows
# side by side and checks that no stream carries another session's data. Both are Daytona-only by
# default: the fault lives in the remote credential path, and a local sandbox has no Secrets to
# lose. `--concurrency-everywhere` runs them on local cells too, which is cheap and proves the
# journeys themselves.
#
# COST. Each concurrent run holds its own Daytona sandbox, about 5 GiB of the organization's disk
# quota, and a parked sandbox keeps counting until its auto-delete window closes. A burst of 16 is
# therefore about 80 GiB in flight, and back-to-back bursts on several cells can exhaust the
# organization's total disk before the first ones are reclaimed. Plan a release run accordingly.
BURST_SIZE = 16
CROSSTALK_CONVERSATIONS = 3
CROSSTALK_APPROVALS = 2
# One cell must not be able to ask for an unbounded number of sandboxes by typo.
CONCURRENCY_MAX_JOBS = 32
CONCURRENCY_EVERYWHERE = False
# Per TURN. `invoke` also gets this as an absolute deadline, so a stream that keeps emitting bytes
# is abandoned rather than followed forever.
CONCURRENCY_TURN_TIMEOUT_SECONDS = 300.0
CONCURRENCY_WAIT_MARGIN_SECONDS = 120.0
# How many lines the `crosstalk` conversations ask for, how many text-delta frames a reply must
# have arrived in, and how big the reply itself must be.
#
# The frame bar is "the reply STREAMED", never a claim about a harness's chunking: measured on
# staging, Pi sends this reply in about 312 frames and Claude sends the same reply in 4 to 7. A
# threshold of 10 read as a Claude failure while every product property held.
#
# The SIZE bar is what makes this a long-output journey rather than a two-word one. 150 numbered
# lines are about 500 characters, so the check passes on either shape: at least 100 lines, or at
# least 600 characters. The real counts stay in the evidence.
CROSSTALK_LINES = 150
CROSSTALK_MIN_TEXT_DELTAS = 2
CROSSTALK_MIN_REPLY_LINES = 100
CROSSTALK_MIN_REPLY_CHARS = 600
# The turn ledger is written after the stream closes. matrix_c5_first_call_race.py waits the same
# second before reading it; the concurrency journeys then poll a few more, because they record the
# rows as evidence rather than asserting on them.
LEDGER_SETTLE_SECONDS = 1.0
LEDGER_POLL_SECONDS = 5.0

# A failure whose text says the model refused the credentials. The CODE is the primary evidence
# (`credential_delivery_failed`), and this regex is the backstop for a deployment whose runner is
# older than the coded frame, so an auth failure can never read as an unexplained error.
AUTH_FAILURE_RE = re.compile(
    r"authentication failed|invalid[_ ]api[_ ]key|unauthorized|\b401\b|credentials",
    re.I,
)
CREDENTIAL_DELIVERY_CODE = "credential_delivery_failed"

# The sandbox provider ran out of room. This is the environment refusing to give the journey what
# it asked for, not the product failing, so it is a SKIP with a loud reason rather than a FAIL.
#
# The match is deliberately narrow and quotes Daytona's own create-path refusal, plus the sentence
# the runner puts in its place (code `sandbox_capacity`) once the provider refused twice. It must
# NEVER grow to cover `rate_limited`, nor the runner's own sandbox-slot limit, which shares the
# `sandbox_capacity` code: an internal limit under a load the product is supposed to support is a
# real finding, and hiding it behind a SKIP would delete the only signal the gate has.
CAPACITY_REFUSAL_RE = re.compile(
    r"total disk limit exceeded|disk quota exceeded|sandbox quota exceeded"
    r"|sandbox provider is at its capacity limit",
    re.I,
)


def _concurrency_skip(cell: dict, what: str) -> dict | None:
    """Concurrency journeys are Daytona-only unless the operator asks for more."""
    if cell["sandbox"] == "daytona" or CONCURRENCY_EVERYWHERE:
        return None
    return {
        "skip": True,
        "why": (
            f"{what} targets the remote credential path, which only a cloud sandbox has "
            f"(cell sandbox={cell['sandbox']}). Run --cell C2, C4, P3 or X2, or pass "
            "--concurrency-everywhere to run it on local cells too."
        ),
    }


def _run_record(label: str, session_id: str, t: "Turn", **extra) -> dict:
    """One run's evidence, in the shape both concurrency journeys report."""
    text = " ".join(t.error_texts + t.errors + ([t.hung_reason] if t.hung else []))
    return {
        "label": label,
        "session_id": session_id,
        "finish_reason": t.finish_reason,
        "error_code": t.error_codes[0] if t.error_codes else None,
        "error_codes": t.error_codes,
        "error_text": sanitize(text),
        "hung": t.hung,
        "ms": t.ms,
        "http": t.http_status,
        **extra,
    }


def _run_concurrently(
    jobs: list,
    turns_per_job: int = 1,
    progress: dict | None = None,
    journey_start: float | None = None,
) -> list:
    """Run every job at the same time, on daemon threads, and always come back.

    A job is `(label, session_id, callable)`. The session id is allocated by the CALLER, before
    the job starts, so a job that never returns still has a record naming the session a human can
    go and look at.

    Threads are daemons on purpose. `ThreadPoolExecutor` cannot cancel a thread that is already
    running, and the interpreter JOINS its worker threads at exit, so one abandoned turn would
    hold the whole gate open. A daemon thread cannot. The turn itself is bounded too: every job
    receives the same absolute deadline and passes it to `invoke`, which abandons the stream there
    rather than reading it forever.

    `progress` is a dict a job writes its current phase into, keyed by label. It is read only
    when a job never returns, which is exactly when nothing else can say how far it got.

    `journey_start` is the monotonic instant the journey began, so a record this function has to
    invent — a hung job, a crashed one — still carries the offsets at which it started and
    stopped. Overlap is only checkable if every job reports both, including the ones that failed.

    `turns_per_job` is how many SEQUENTIAL turns one job runs, and the bound is that many per-turn
    timeouts plus one margin. A two-turn job judged against a one-turn bound would be called hung
    for a limit it never had, which reports a product fault that is really an arithmetic error in
    the check.
    """
    span = max(1, turns_per_job) * CONCURRENCY_TURN_TIMEOUT_SECONDS
    wait_for = span + CONCURRENCY_WAIT_MARGIN_SECONDS
    started = time.monotonic()
    origin = journey_start if journey_start is not None else started
    end_by = started + wait_for
    done: dict = {}
    submitted: dict = {}
    threads = []
    for label, session_id, job in jobs:
        submitted[label] = round(time.monotonic() - origin, 2)

        def target(label=label, job=job):
            try:
                done[label] = job()
            except Exception as e:  # a crash is one run's result, not the journey's
                done[label] = {
                    "ok": False,
                    "phase": (progress or {}).get(label, "unknown"),
                    "started_s": submitted.get(label),
                    "ended_s": round(time.monotonic() - origin, 2),
                    "why": sanitize(f"driver exception: {type(e).__name__}: {e}"),
                }

        thread = threading.Thread(target=target, name=f"qa-{label}", daemon=True)
        thread.start()
        threads.append(thread)
    for thread in threads:
        thread.join(max(0.0, end_by - time.monotonic()))
    gave_up_at = round(time.monotonic() - origin, 2)
    records = []
    for label, session_id, _ in jobs:
        record = done.get(label)
        if record is None:
            record = {
                "ok": False,
                "hung": True,
                "phase": (progress or {}).get(label, "unknown"),
                "started_s": submitted.get(label),
                "ended_s": gave_up_at,
                "why": (
                    f"still running after {wait_for:.0f}s "
                    f"({max(1, turns_per_job)} turn(s) at "
                    f"{CONCURRENCY_TURN_TIMEOUT_SECONDS:.0f}s plus a "
                    f"{CONCURRENCY_WAIT_MARGIN_SECONDS:.0f}s margin)"
                ),
            }
        record.setdefault("label", label)
        record.setdefault("session_id", session_id)
        record.setdefault("started_s", submitted.get(label))
        record.setdefault("ended_s", gave_up_at)
        records.append(record)
    return sorted(records, key=lambda r: r["label"])


def _is_capacity_refusal(run: dict) -> str | None:
    """The provider's own capacity refusal on THIS run, or None."""
    text = str(run.get("error_text") or "") + " " + str(run.get("why") or "")
    hit = CAPACITY_REFUSAL_RE.search(text)
    return hit.group(0) if hit else None


def _concurrency_verdict(runs: list, n: int, headline: str) -> dict:
    """The shared summary: what failed, and the codes that say why."""
    failed = [r for r in runs if not r.get("ok")]
    codes = sorted({c for r in runs for c in (r.get("error_codes") or [])})
    texts = " ".join(str(r.get("error_text") or "") for r in runs)
    hung = [r["label"] for r in runs if r.get("hung")]
    # Both sets, always. A capacity refusal excuses ONLY the runs it actually refused: if one run
    # died on disk and another came back `credential_delivery_failed`, the journey found the fault
    # it exists to find, and a SKIP would delete that result.
    capacity = {
        r["label"]: reason
        for r in failed
        if (reason := _is_capacity_refusal(r)) is not None
    }
    product = [r for r in failed if r["label"] not in capacity]
    if capacity and not product:
        return {
            "skip": True,
            "why": (
                f"ENVIRONMENT, NOT THE PRODUCT: the sandbox provider refused "
                f"{len(capacity)}/{n} runs on capacity ({sorted(capacity.values())[0]}), and no "
                "run failed for any other reason. A burst holds about 5 GiB per sandbox and a "
                "parked sandbox keeps counting until it is deleted, so free the organization's "
                "disk or lower --burst-size, then run this cell again. Nothing about the product "
                "was measured."
            ),
            "capacity_refusals": sorted(capacity),
            "failed": len(failed),
            "total": n,
            "runs": runs,
        }
    why = f"{headline}: {len(failed)}/{n} failed"
    if capacity:
        why += (
            f" ({len(product)} product failure(s) and {len(capacity)} capacity refusal(s) "
            f"{sorted(capacity)}; the capacity refusals excuse themselves and nothing else)"
        )
    if codes:
        why += f", runner error codes {codes}"
    if CREDENTIAL_DELIVERY_CODE in codes:
        count = sum(
            1 for r in runs if CREDENTIAL_DELIVERY_CODE in (r.get("error_codes") or [])
        )
        why += (
            f". CREDENTIAL DELIVERY FAILED on {count} run(s): the provider key never reached the "
            "model on a cold sandbox. This is AGE-4249, and it is the fault this journey exists "
            "to catch"
        )
    elif failed and AUTH_FAILURE_RE.search(texts):
        why += (
            ". At least one run failed on an AUTHENTICATION refusal. Read error_text per run: a "
            "cold sandbox that never got its credential wiring fails exactly this way"
        )
    if hung:
        why += f". Abandoned at the deadline: {hung}"
    if not failed:
        why += (
            ". A PASS here is probabilistic: at the incident's 8 percent per-cold-start rate, "
            f"{n} runs miss the fault {0.92**n:.0%} of the time"
        )
    return {
        "pass": not failed,
        "why": why,
        "failed": len(failed),
        "product_failures": len(product),
        "capacity_refusals": sorted(capacity),
        "total": n,
        "error_codes": codes,
        "hung": hung,
        "runs": runs,
    }


def _warm_reuse_evidence(session_id: str) -> dict:
    """The turn ledger's view of one session, polled briefly. EVIDENCE, never a verdict.

    `crosstalk` records this and does not fail on it. Two sandbox ids across a session can be
    perfectly correct here: a preflight rebuild replaces the sandbox on purpose (LESSONS.md, the
    credential-preflight entry). The `warm` journey owns the warm-reuse claim, on a quiet
    deployment where a second id really does mean the turn was not served warm.
    """
    deadline = time.monotonic() + LEDGER_POLL_SECONDS
    agents: list = []
    sandboxes: list = []
    polls = 0
    while True:
        polls += 1
        agents, sandboxes = _ledger_ids(session_id)
        if (agents or sandboxes) or time.monotonic() >= deadline:
            break
        time.sleep(LEDGER_SETTLE_SECONDS)
    return {
        "agent_session_ids": agents,
        "sandbox_ids": sandboxes,
        "ids_stable": len(agents) == 1 and len(sandboxes) == 1,
        "ledger_rows_seen": bool(agents or sandboxes),
        "polls": polls,
        "note": (
            "evidence only; a preflight rebuild legitimately yields two sandbox ids, and the "
            "`warm` journey owns the warm-reuse verdict"
        ),
    }


def j_burst(cell: dict) -> dict:
    """N first messages, sent to N brand new sessions at the same time.

    Every run must finish normally and reply with its OWN nonce. A fresh session id is a pool key
    the runner has never seen, so each run creates a sandbox from cold. That is what makes this
    journey a credential-delivery probe rather than a load test: N cold starts in one burst,
    against a fault that only some cold starts hit.

    The nonce does double duty. It proves the reply belongs to this run (the model cannot guess
    it), and a nonce from another run appearing here would prove the streams crossed.
    """
    if skip := _concurrency_skip(cell, "a burst of cold starts"):
        return skip
    n = BURST_SIZE
    if n < 1:
        return {"pass": False, "why": "--burst-size must be at least 1"}
    nonces = {i: f"QA-BURST-{uuid.uuid4().hex[:12].upper()}" for i in range(n)}
    params = template(
        cell,
        instructions="Be terse. Reply with exactly what is asked and nothing else.",
    )
    journey_start = time.monotonic()
    deadline = journey_start + CONCURRENCY_TURN_TIMEOUT_SECONDS
    sessions = {i: str(uuid.uuid4()) for i in range(n)}
    progress: dict = {}

    def one(i: int) -> dict:
        started = time.monotonic() - journey_start
        progress[f"burst-{i:02d}"] = "turn"
        nonce = nonces[i]
        t = invoke(
            sessions[i],
            [user_msg(f"Reply with exactly: {nonce}")],
            params,
            timeout=CONCURRENCY_TURN_TIMEOUT_SECONDS,
            deadline=deadline,
        )
        mine = nonce in t.reply
        theirs = sorted(v for k, v in nonces.items() if k != i and v in t.reply)
        record = _run_record(
            f"burst-{i:02d}",
            sessions[i],
            t,
            phase="done",
            started_s=round(started, 2),
            ended_s=round(time.monotonic() - journey_start, 2),
            own_nonce_in_reply=mine,
            other_nonces_in_reply=theirs,
            reply=sanitize(t.reply, 120),
        )
        record["ok"] = bool(
            t.finish_reason == "stop"
            and not t.errors
            and not t.error_codes
            and not t.hung
            and mine
            and not theirs
        )
        return record

    runs = _run_concurrently(
        [(f"burst-{i:02d}", sessions[i], lambda i=i: one(i)) for i in range(n)],
        progress=progress,
        journey_start=journey_start,
    )
    result = _concurrency_verdict(
        runs, n, f"{n} first messages sent at the same time on {n} fresh sessions"
    )
    bleed = [r["label"] for r in runs if r.get("other_nonces_in_reply")]
    if bleed and not result.get("skip"):
        result["pass"] = False
        result["why"] += f". Nonce bleed between sessions: {bleed}"
    result["nonce_bleed"] = bleed
    return result


def j_crosstalk(cell: dict) -> dict:
    """Long conversations and approval flows, all running at the same time.

    Two shapes share the deployment. K conversations ask for a long deterministic output over two
    turns on ONE session each, and M approval flows pause and resume beside them. Together they
    hold several sandboxes, several streams and several parked gates open at once, which is the
    state a single-run gate never reaches.

    What this asserts:

      - Every turn arrives as more than one text-delta frame AND carries a reply of the size the
        prompt asked for (at least 100 lines, or 600 characters). "It streamed" and "it answered
        at length" are different claims and this journey makes both.
      - Every turn ends with the nonce that belongs to THAT turn, and with no other nonce in the
        journey. Exclusivity covers the other turn of the same conversation and every approval,
        so a replayed or crossed stream cannot pass.
      - Every approval pauses and resumes, and the resumed output carries that flow's own nonce
        and no other. A gate that parks under load and never comes back is the same defect class
        as a stream that never finishes.

        NOT ON CODEX. The codex gate rides a platform tool with empty arguments rather than the
        shell, so its approval command cannot carry a nonce. Those records set
        `nonce_checked=false` and the isolation claim is simply not made there, rather than being
        faked. Everything else about a codex approval is asserted as usual.
      - Warm reuse is RECORDED, not required. See `_warm_reuse_evidence`.

    Every job reports the offsets, from the journey's start, at which it began and ended, so a
    reader can confirm afterwards that the runs really did overlap. There is no barrier: the point
    is a realistic pile-up, not a synchronised stress test.
    """
    if skip := _concurrency_skip(cell, "concurrent conversations and approvals"):
        return skip
    conversations = CROSSTALK_CONVERSATIONS
    approvals = CROSSTALK_APPROVALS
    if conversations < 1 and approvals < 1:
        return {
            "pass": False,
            "why": "crosstalk needs at least one conversation or one approval",
        }
    # Every nonce in the journey, so each job can check its own AND everyone else's.
    nonces = {
        (i, turn): f"QA-XT{i:02d}{turn}-{uuid.uuid4().hex[:10].upper()}"
        for i in range(conversations)
        for turn in ("A", "B")
    }
    approval_nonces = {
        i: f"QA-XTAP{i:02d}-{uuid.uuid4().hex[:10].upper()}" for i in range(approvals)
    }
    all_nonces = dict(nonces)
    all_nonces.update({("approval", i): v for i, v in approval_nonces.items()})
    params = template(
        cell,
        instructions=(
            "Be terse. Answer directly in text. Do not use any tool. Do exactly what is "
            "asked and nothing more."
        ),
    )
    journey_start = time.monotonic()
    # Both halves run two sequential turns, so a job may take two per-turn timeouts.
    deadline = journey_start + 2 * CONCURRENCY_TURN_TIMEOUT_SECONDS
    conv_sessions = {i: str(uuid.uuid4()) for i in range(conversations)}
    appr_sessions = {i: str(uuid.uuid4()) for i in range(approvals)}
    # How far each job got, so a job that never returns still says where it stopped.
    progress: dict = {}

    def foreign(mine: list, text: str) -> list:
        """Every nonce in the journey that is NOT this turn's and appears in the text."""
        return sorted({v for v in all_nonces.values() if v not in mine and v in text})

    def long_prompt(first: int, last: int, nonce: str) -> str:
        return (
            f"Print the numbers {first} to {last}, one per line, then print {nonce} "
            "on its own line as the last line. Print nothing else."
        )

    def big_enough(reply: str) -> bool:
        return (
            len(reply.splitlines()) >= CROSSTALK_MIN_REPLY_LINES
            or len(reply) >= CROSSTALK_MIN_REPLY_CHARS
        )

    def conversation(i: int) -> dict:
        started = time.monotonic() - journey_start
        session = conv_sessions[i]
        label = f"conversation-{i:02d}"
        a, b = nonces[(i, "A")], nonces[(i, "B")]
        progress[label] = phase = "turn1"
        msgs = [user_msg(long_prompt(1, CROSSTALK_LINES, a))]
        t1 = invoke(
            session,
            msgs,
            params,
            timeout=CONCURRENCY_TURN_TIMEOUT_SECONDS,
            deadline=deadline,
        )
        # Byte-faithful history, so the runner's history fingerprint still matches and turn 2 is
        # genuinely a continuation. A text-only replay would evict the session (see
        # assistant_message()).
        progress[label] = phase = "turn2"
        msgs = msgs + [
            t1.assistant_message(),
            user_msg(long_prompt(CROSSTALK_LINES + 1, CROSSTALK_LINES * 2, b)),
        ]
        t2 = invoke(
            session,
            msgs,
            params,
            timeout=CONCURRENCY_TURN_TIMEOUT_SECONDS,
            deadline=deadline,
        )
        progress[label] = phase = "ledger"
        warm = _warm_reuse_evidence(session)
        progress[label] = phase = "done"
        deltas = [t1.frames.count("text-delta"), t2.frames.count("text-delta")]
        lines = [len(t1.reply.splitlines()), len(t2.reply.splitlines())]
        chars = [len(t1.reply), len(t2.reply)]
        streamed = all(d >= CROSSTALK_MIN_TEXT_DELTAS for d in deltas)
        long_enough = big_enough(t1.reply) and big_enough(t2.reply)
        mine = a in t1.reply and b in t2.reply
        bled = sorted(set(foreign([a], t1.reply) + foreign([b], t2.reply)))
        clean = (
            t1.finish_reason == "stop"
            and t2.finish_reason == "stop"
            and not t1.errors
            and not t2.errors
            and not t1.error_codes
            and not t2.error_codes
            and not t1.hung
            and not t2.hung
        )
        record = _run_record(
            label,
            session,
            t2,
            kind="conversation",
            phase=phase,
            started_s=round(started, 2),
            ended_s=round(time.monotonic() - journey_start, 2),
            text_deltas=deltas,
            reply_lines=lines,
            reply_chars=chars,
            long_enough=long_enough,
            own_nonces_in_replies=mine,
            other_nonces_in_replies=bled,
            warm_reuse=warm,
            turn1=t1.summary(),
            turn2=t2.summary(),
        )
        # Turn 1's codes belong in the record too: _run_record reads turn 2 only.
        record["error_codes"] = sorted(set(t1.error_codes + t2.error_codes))
        record["error_code"] = (
            record["error_codes"][0] if record["error_codes"] else None
        )
        record["error_text"] = sanitize(
            " ".join(t1.error_texts + t1.errors + t2.error_texts + t2.errors)
        )
        record["hung"] = bool(t1.hung or t2.hung)
        record["ok"] = bool(clean and streamed and long_enough and mine and not bled)
        return record

    def approval(i: int) -> dict:
        started = time.monotonic() - journey_start
        session = appr_sessions[i]
        label = f"approval-{i:02d}"
        progress[label] = "paused"
        nonce = approval_nonces[i]
        # A MUTATING command, so Claude's read-only auto-approval cannot skip the gate, carrying
        # this flow's own nonce so its output can be told apart from every other flow's.
        prompt = (
            f"Use the bash tool to run exactly: "
            f"echo {nonce} > /tmp/qa-{nonce}.txt && cat /tmp/qa-{nonce}.txt "
            "and reply with only its stdout."
        )
        r = _approval_flow(
            cell,
            approved=True,
            timeout=CONCURRENCY_TURN_TIMEOUT_SECONDS,
            deadline=deadline,
            session_id=session,
            prompt=prompt,
        )
        progress[label] = "resumed"
        summaries = [
            s for s in (r.get("turn_paused"), r.get("turn_resumed"), r.get("turn")) if s
        ]
        codes = sorted(set(r.get("error_codes") or []))
        errors = [e for s in summaries for e in (s.get("errors") or [])]
        output = str(r.get("resumed_output") or "")
        # Codex gates a platform tool with empty arguments, not the shell, so it cannot carry a
        # nonce. The isolation claim is not made there rather than being faked.
        nonce_checked = cell["harness"] != "codex"
        mine = (nonce in output) if nonce_checked else None
        bled = foreign([nonce], output) if nonce_checked else []
        return {
            "label": label,
            "kind": "approval",
            "phase": "resumed" if r.get("turn_resumed") else "paused",
            "started_s": round(started, 2),
            "ended_s": round(time.monotonic() - journey_start, 2),
            "ok": bool(
                r.get("pass")
                and not codes
                and not r.get("hung")
                and not any(s.get("hung") for s in summaries)
                and (mine is not False)
                and not bled
            ),
            "session_id": r.get("session_id") or session,
            "finish_reason": r.get("resumed_finish"),
            "http": (summaries[-1].get("http") if summaries else None),
            "ms": sum(int(s.get("ms") or 0) for s in summaries),
            "error_code": codes[0] if codes else None,
            "error_codes": codes,
            "error_text": sanitize(" ".join(str(e) for e in errors)),
            "hung": bool(r.get("hung")) or any(s.get("hung") for s in summaries),
            "why": r.get("why"),
            "paused_finish_other": r.get("paused_finish_other"),
            "nonce_checked": nonce_checked,
            "own_nonce_in_output": mine,
            "other_nonces_in_output": bled,
            "resumed_output": sanitize(output, 200),
            "turn_paused": r.get("turn_paused"),
            "turn_resumed": r.get("turn_resumed"),
        }

    jobs = [
        (f"conversation-{i:02d}", conv_sessions[i], lambda i=i: conversation(i))
        for i in range(conversations)
    ] + [
        (f"approval-{i:02d}", appr_sessions[i], lambda i=i: approval(i))
        for i in range(approvals)
    ]
    runs = _run_concurrently(
        jobs, turns_per_job=2, progress=progress, journey_start=journey_start
    )
    total = len(jobs)
    result = _concurrency_verdict(
        runs,
        total,
        (
            f"{conversations} two-turn conversations with long output and {approvals} approval "
            "flows, all at the same time"
        ),
    )
    if result.get("skip"):
        return result
    bleed = [
        r["label"]
        for r in runs
        if r.get("other_nonces_in_replies") or r.get("other_nonces_in_output")
    ]
    thin = [
        r["label"]
        for r in runs
        if r.get("kind") == "conversation"
        and not all(
            d >= CROSSTALK_MIN_TEXT_DELTAS for d in (r.get("text_deltas") or [0])
        )
    ]
    short = [
        r["label"]
        for r in runs
        if r.get("kind") == "conversation" and r.get("long_enough") is False
    ]
    if bleed:
        result["pass"] = False
        result["why"] += f". Nonce bleed between sessions: {bleed}"
    if thin:
        result["why"] += (
            f". These conversations never streamed {CROSSTALK_MIN_TEXT_DELTAS} text-delta "
            f"frames on both turns: {thin}"
        )
    if short:
        result["why"] += (
            f". These conversations answered below the size the prompt asked for "
            f"({CROSSTALK_MIN_REPLY_LINES} lines or {CROSSTALK_MIN_REPLY_CHARS} characters): "
            f"{short}"
        )
    result["nonce_bleed"] = bleed
    result["not_streamed"] = thin
    result["too_short"] = short
    result["overlap_s"] = [
        {
            "label": r["label"],
            "started_s": r.get("started_s"),
            "ended_s": r.get("ended_s"),
        }
        for r in runs
    ]
    return result


JOURNEYS = {
    "chat": j1_chat,
    "mount": j2_mount,
    "tool": j3_tool,
    "approve": j4_approve,
    "deny": j4_deny,
    "commit": j5_commit,
    "warm": j6_warm,
    "cold1": j6_cold1,
    "park": j6_park,
    "cold2": j6_cold2,
    "mcp": j7_mcp,
    "rule_deny": j_rule_deny,
    "rule_allow": j_rule_allow,
    "rule_case": j_rule_case,
    "builtin_grep": j_builtin_grep,
    "secret_opaque": j_secret_opaque,
    "rotate": j_rotate,
    "parallel": j_hosted_parallel,
    "refresh": j_hosted_refresh,
    "dead": j_hosted_dead,
    "relogin_needed": j_hosted_relogin_needed,
    "burst": j_burst,
    "crosstalk": j_crosstalk,
}


def _load_session_control_result(path: str) -> dict:
    """Load and summarize a complete standalone session-control result."""
    result_path = pathlib.Path(path).expanduser()
    try:
        payload = json.loads(result_path.read_text())
    except (OSError, json.JSONDecodeError) as exc:
        raise SystemExit(
            f"Cannot read --session-control-results {result_path}: {exc}"
        ) from exc

    cells = payload.get("cells")
    if not isinstance(cells, dict):
        raise SystemExit(
            f"Invalid session-control result {result_path}: expected a top-level cells object."
        )

    # Import the standalone driver's registry instead of copying its cell names here. A newly
    # added session-control cell must become release-mandatory without a second list to update.
    from session_control import CELLS as session_control_cells

    missing = sorted(set(session_control_cells) - set(cells))
    if missing:
        raise SystemExit(
            f"Incomplete session-control result {result_path}: missing cells: "
            + ", ".join(missing)
        )

    statuses: dict[str, str] = {}
    for name in session_control_cells:
        entry = cells.get(name)
        verdict = entry.get("verdict") if isinstance(entry, dict) else None
        if (
            not isinstance(verdict, dict)
            or not isinstance(verdict.get("pass"), bool)
            or not isinstance(verdict.get("skip"), bool)
            or (verdict["pass"] and verdict["skip"])
        ):
            raise SystemExit(
                f"Invalid session-control result {result_path}: cell {name!r} has no valid "
                "PASS/FAIL/SKIP verdict."
            )
        statuses[name] = (
            "SKIP" if verdict["skip"] else ("PASS" if verdict["pass"] else "FAIL")
        )

    failed = sorted(name for name, status in statuses.items() if status == "FAIL")
    skipped = sorted(name for name, status in statuses.items() if status == "SKIP")
    return {
        "path": str(result_path),
        "status": "FAIL" if failed else ("INCOMPLETE" if skipped else "PASS"),
        "failed": failed,
        "skipped": skipped,
    }


def _session_control_result_label(result: dict) -> str:
    label = f"recorded {result['status']}"
    if result["skipped"]:
        label += "; SKIPPED, UNTESTED: " + ", ".join(result["skipped"])
    return label


def main() -> int:
    global SUBSCRIPTION_SLUG, RUNNER_CONTAINER, SUBSCRIPTION_EXPIRE_CMD
    global SUBSCRIPTION_CACHE_WAIT, SUBSCRIPTION_DB_CONTAINER, SUBSCRIPTION_DB_NAME
    global SUBSCRIPTION_DB_USER, SUBSCRIPTION_STACK_ENV, SUBSCRIPTION_REDIS_CONTAINER
    # Declared here, not beside the assignments below, because the flag help strings read these
    # module defaults and a `global` statement must precede every use of the name in a function.
    global BURST_SIZE, CROSSTALK_CONVERSATIONS, CROSSTALK_APPROVALS
    global CONCURRENCY_EVERYWHERE, CONCURRENCY_TURN_TIMEOUT_SECONDS
    p = argparse.ArgumentParser()
    p.add_argument(
        "--cell",
        action="append",
        choices=sorted(CELLS),
        help=f"one of {sorted(CELLS)} (default C3 if neither --cell nor --all is given)",
    )
    p.add_argument("--all", action="store_true")
    p.add_argument(
        "--only",
        action="append",
        choices=sorted(JOURNEYS),
        help=f"one of {sorted(JOURNEYS)}",
    )
    p.add_argument(
        "--custom-slug",
        help="vault slug of the custom OpenAI-compatible provider (P2/P2b/P3)",
    )
    p.add_argument(
        "--custom-name",
        help=(
            "display NAME of the custom connection. `model_keys` is built from the name, not "
            "the stable slug, so this is required for P2/P2b/P3."
        ),
    )
    p.add_argument(
        "--mcp-url",
        help=f"public HTTPS MCP server URL for the `mcp` journey (default: {DEFAULT_MCP_URL})",
    )
    p.add_argument(
        "--model",
        help="override the cell's model (e.g. `haiku` on a Claude cell; aliases only on Claude — F-007)",
    )
    p.add_argument(
        "--require-store",
        action="store_true",
        help=(
            "treat a missing durable cwd mount as a FAILURE in the continuity journeys instead "
            "of a SKIP. Pass this on any deployment that is supposed to have an object store — "
            "it is what stops 'the store was not in play' from reading as green."
        ),
    )
    p.add_argument(
        "--store-settle",
        type=float,
        default=45.0,
        help="seconds to wait for a just-written file to appear as an object (default 45)",
    )
    p.add_argument(
        "--park-wait",
        type=float,
        default=None,
        help=(
            "Seconds the `park` journey idles before resuming, overriding the default "
            "(the runner's Daytona session idle TTL plus a margin). Raise it when a deployment "
            "runs a longer AGENTA_RUNNER_DAYTONA_SESSION_IDLE_TTL_MS, or the resume lands while "
            "the session is still pooled and the journey measures `warm` instead."
        ),
    )
    p.add_argument(
        "--cold2-replace-cmd",
        default=os.environ.get("AGENTA_QA_RUNNER_REPLACE_CMD"),
        help=(
            "shell command that replaces the runner replica, for the cold2 journey. MUST SIGKILL: "
            "on SIGTERM the runner destroys every sandbox it owns, including the session under "
            "test. It must also START the replacement itself and return only once it is serving, "
            "because Docker skips the restart policy for an operator-issued kill. So: "
            "`docker kill -s KILL <runner> && docker start <runner>` plus a wait for health, NOT "
            "a bare `docker kill`. Without it, cold2 SKIPs."
        ),
    )
    p.add_argument(
        "--subscription-slug",
        default=SUBSCRIPTION_SLUG,
        help=(
            "vault slug of the hosted subscription connection cells H1/H2 use "
            f"(default {SUBSCRIPTION_SLUG!r}). Both cells SKIP when the project has no such "
            "connection in state `ready`."
        ),
    )
    p.add_argument(
        "--runner",
        "--runner-container",
        dest="runner_container",
        default=os.environ.get("AGENTA_QA_RUNNER_CONTAINER", ""),
        help=(
            "runner replica the driver may reach into (docker exec) to break one sandbox's copy "
            "of a hosted login. Needed by the `refresh` and `dead` journeys on H1; without it "
            "they SKIP."
        ),
    )
    p.add_argument(
        "--db-container",
        default=os.environ.get("AGENTA_QA_DB_CONTAINER", ""),
        help=(
            "postgres container the `refresh` journey expires the STORED login in, with a "
            "pgcrypto update of the connection's row. Pair it with --stack-env. Without either "
            "this pair or --subscription-expire-cmd, `refresh` SKIPs."
        ),
    )
    p.add_argument(
        "--db-name",
        default=SUBSCRIPTION_DB_NAME,
        help=f"database inside --db-container (default {SUBSCRIPTION_DB_NAME})",
    )
    p.add_argument(
        "--db-user",
        default=SUBSCRIPTION_DB_USER,
        help=f"postgres role inside --db-container (default {SUBSCRIPTION_DB_USER})",
    )
    p.add_argument(
        "--stack-env",
        default=os.environ.get("AGENTA_QA_STACK_ENV", ""),
        help=(
            "path to the deployment's env file, read for AGENTA_CRYPT_KEY so the `refresh` "
            "journey can decrypt and re-encrypt the stored login. The key is passed to the "
            "container through its environment and never printed, and never reaches a command "
            "line on this host."
        ),
    )
    p.add_argument(
        "--redis-container",
        default=os.environ.get("AGENTA_QA_REDIS_CONTAINER", ""),
        help=(
            "redis container holding the API's cached vault read. The `refresh` journey clears "
            "this project's cached read after expiring the login, because an expiry written "
            "straight into the column does not invalidate it. Without this flag the journey must "
            "wait out the cache TTL instead (see --subscription-cache-wait)."
        ),
    )
    p.add_argument(
        "--subscription-expire-cmd",
        default=os.environ.get("AGENTA_QA_SUBSCRIPTION_EXPIRE_CMD", ""),
        help=(
            "alternative to --db-container/--stack-env for a deployment whose database this "
            "driver cannot reach: a shell command that expires the STORED login, with "
            "`{secret_id}` substituted for the connection's id. It wins when both are given."
        ),
    )
    p.add_argument(
        "--subscription-cache-wait",
        type=float,
        default=SUBSCRIPTION_CACHE_WAIT,
        help=(
            "seconds the `refresh` journey waits after expiring the stored login, so the API's "
            f"cached vault read lapses (default {SUBSCRIPTION_CACHE_WAIT:.0f}, which assumes the "
            "cache was CLEARED and covers only the runner's own poll). With no cache clear, raise "
            "this past the deployment's cache TTL of 300 seconds, or the turn is served the "
            "pre-expiry copy and the journey measures the cache, not a refresh."
        ),
    )
    p.add_argument(
        "--burst-size",
        type=int,
        default=BURST_SIZE,
        help=(
            "first messages the `burst` journey sends at the same time, each on a fresh session "
            f"and therefore a cold sandbox (default {BURST_SIZE}, maximum "
            f"{CONCURRENCY_MAX_JOBS}). At the incident's 8 percent per-cold-start fault rate, 8 "
            "runs miss the fault 51 percent of the time and 16 miss it 26 percent. Each run "
            "holds about 5 GiB of Daytona disk."
        ),
    )
    p.add_argument(
        "--crosstalk-conversations",
        type=int,
        default=CROSSTALK_CONVERSATIONS,
        help=(
            "two-turn conversations with long output the `crosstalk` journey runs at the same "
            f"time (default {CROSSTALK_CONVERSATIONS})"
        ),
    )
    p.add_argument(
        "--crosstalk-approvals",
        type=int,
        default=CROSSTALK_APPROVALS,
        help=(
            "approval flows the `crosstalk` journey interleaves with those conversations "
            f"(default {CROSSTALK_APPROVALS})"
        ),
    )
    p.add_argument(
        "--concurrency-everywhere",
        action="store_true",
        help=(
            "run `burst` and `crosstalk` on local cells too. They target the remote credential "
            "path, so they are Daytona-only by default."
        ),
    )
    p.add_argument(
        "--concurrency-timeout",
        type=float,
        default=CONCURRENCY_TURN_TIMEOUT_SECONDS,
        help=(
            "seconds one concurrent run may take before it is recorded as hung (default "
            f"{CONCURRENCY_TURN_TIMEOUT_SECONDS:.0f})"
        ),
    )
    p.add_argument(
        "--env-file",
        help=f"credentials file (fallback when the env vars are unset; default {DEFAULT_ENV_FILE})",
    )
    p.add_argument(
        "--release-base",
        help=(
            "git ref the release branches from (e.g. `origin/main`). The driver reads the "
            "release's own changed paths, activates the matching rules in path_triggers.py, and "
            "adds the cells they make MANDATORY to this run. Pass it on every release run."
        ),
    )
    p.add_argument(
        "--changed-path",
        action="append",
        help=(
            "a changed path, instead of asking git. Repeatable. For a deployment whose checkout "
            "is not the release branch, and for testing the rules themselves."
        ),
    )
    p.add_argument(
        "--repo",
        help="repository the release diff is read from (default: the current directory)",
    )
    p.add_argument(
        "--session-control-results",
        help=(
            "results.json written by resources/session_control.py. Required when a path rule "
            "makes that standalone driver mandatory; all of its cells must be recorded."
        ),
    )
    args = p.parse_args()

    resolve_credentials(args.env_file)

    global REQUIRE_STORE, STORE_SETTLE_SECONDS, COLD2_REPLACE_CMD
    global PARK_IDLE_TTL_SECONDS, PARK_MARGIN_SECONDS
    # A count of zero would make a concurrency journey pass on nothing, which is the one result
    # this class of check must never produce. Stop before spending a single run. The two
    # crosstalk halves may each be zero, because either half alone is a valid narrower run, but
    # not both.
    if args.burst_size < 1:
        raise SystemExit(f"--burst-size must be at least 1 (got {args.burst_size}).")
    # A cap, because every concurrent run holds a sandbox worth about 5 GiB of the Daytona
    # organization's disk quota, and a parked sandbox keeps counting until it is deleted. A typo
    # here bills real capacity and can take the whole organization down for everyone else.
    # The cap is on what runs AT ONCE, so crosstalk counts against its TOTAL: 20 conversations
    # and 20 approvals is 40 sandboxes however the two flags are spelled.
    capped = (
        ("--burst-size", args.burst_size),
        (
            "--crosstalk-conversations plus --crosstalk-approvals",
            args.crosstalk_conversations + args.crosstalk_approvals,
        ),
    )
    for flag, value in capped:
        if value > CONCURRENCY_MAX_JOBS:
            raise SystemExit(
                f"{flag} is capped at {CONCURRENCY_MAX_JOBS} concurrent runs (got {value}). Each "
                "run holds its own sandbox, about 5 GiB of the Daytona organization's disk, and a "
                "parked sandbox keeps counting until its auto-delete window closes. Run the cell "
                "twice instead of asking for more at once."
            )
    if min(args.crosstalk_conversations, args.crosstalk_approvals) < 0:
        raise SystemExit(
            "--crosstalk-conversations and --crosstalk-approvals cannot be negative."
        )
    if args.crosstalk_conversations + args.crosstalk_approvals < 1:
        raise SystemExit(
            "crosstalk needs at least one conversation or one approval; both counts are 0."
        )
    BURST_SIZE = args.burst_size
    CROSSTALK_CONVERSATIONS = args.crosstalk_conversations
    CROSSTALK_APPROVALS = args.crosstalk_approvals
    CONCURRENCY_EVERYWHERE = args.concurrency_everywhere
    CONCURRENCY_TURN_TIMEOUT_SECONDS = args.concurrency_timeout
    REQUIRE_STORE = args.require_store
    STORE_SETTLE_SECONDS = args.store_settle
    COLD2_REPLACE_CMD = args.cold2_replace_cmd
    if args.park_wait is not None:
        # One flag, one knob: the caller states the total idle, so the margin is already in it.
        PARK_IDLE_TTL_SECONDS = args.park_wait
        PARK_MARGIN_SECONDS = 0.0

    cells = list(CELLS) if args.all else (args.cell or ["C3"])
    journeys = args.only or list(JOURNEYS)

    # Path-scoped rules: the release's own diff decides what else must run. Resolved BEFORE the
    # run so a mandatory cell is added to the selection rather than reported as missing after the
    # fact, and so a rule naming a cell nobody has written yet fails immediately instead of
    # spending the whole matrix first.
    triggered: dict = {}
    triggered_journeys: dict = {}
    if args.release_base or args.changed_path:
        paths = list(args.changed_path or [])
        if args.release_base:
            repo = pathlib.Path(args.repo) if args.repo else None
            paths += changed_paths(args.release_base, repo=repo)
        triggered = mandatory_cells(paths)
        triggered_journeys = mandatory_journeys(paths)
    missing_cells = [
        cell for cell in triggered if cell not in CELLS and not (HERE / cell).exists()
    ]
    external_cells = [
        cell for cell in triggered if cell not in CELLS and cell not in missing_cells
    ]
    session_control_result = None
    if "session_control.py" in external_cells:
        if not args.session_control_results:
            raise SystemExit(
                "This release makes session_control.py mandatory. Run it separately, then pass "
                "its results.json with --session-control-results."
            )
        session_control_result = _load_session_control_result(
            args.session_control_results
        )
    for cell in triggered:
        if cell in CELLS and cell not in cells:
            cells.append(cell)
    missing_journeys = [name for name in triggered_journeys if name not in JOURNEYS]
    if missing_journeys:
        raise SystemExit(
            "The release diff makes these journeys mandatory, but they do not exist: "
            + ", ".join(missing_journeys)
        )
    for journey in triggered_journeys:
        if journey not in journeys:
            journeys.append(journey)
    if triggered:
        print("Path-scoped rules make these cells MANDATORY for this release:")
        for cell, why in triggered.items():
            where = (
                "added to this run"
                if cell in CELLS
                else (
                    "MISSING — no such cell exists"
                    if cell in missing_cells
                    else (
                        _session_control_result_label(session_control_result)
                        if cell == "session_control.py" and session_control_result
                        else "run it separately"
                    )
                )
            )
            print(f"  {cell} ({where})")
            for path in why:
                print(f"      because this release changed {path}")
        print()
    if triggered_journeys:
        print("Path-scoped rules make these journeys MANDATORY for this release:")
        for journey, why in triggered_journeys.items():
            print(f"  {journey} (added to this run)")
            for path in why:
                print(f"      because this release changed {path}")
        print()
    if missing_cells:
        # The release changed code a rule protects and the cell that protects it does not exist.
        # Reporting that as a skip would be the exact failure this mechanism exists to prevent:
        # a gate green on coverage nobody wrote.
        raise SystemExit(
            "The release diff makes these cells mandatory, but they do not exist in "
            f"{HERE}: {', '.join(missing_cells)}. Write the cell, or change the rule in "
            "path_triggers.py that demands it. Do not run the gate without it."
        )
    selected_custom_cells = [cell for cell in ("P2", "P2b", "P3") if cell in cells]
    if selected_custom_cells and not args.custom_slug:
        # Fail fast, before creating a run directory or spending any journeys: P2 (OpenRouter as
        # a custom OpenAI-compatible provider) has no vault slug until --custom-slug is set, so
        # every P2 journey would otherwise just fail downstream and waste the rest of the matrix.
        raise SystemExit(
            "Cells P2/P2b/P3 require --custom-slug <vault slug of the custom OpenAI-compatible "
            "provider>. Pass it explicitly, or drop them with --cell (omit --all)."
        )
    if args.model:
        for cid in cells:
            CELLS[cid]["model"] = args.model
    if selected_custom_cells:
        if not args.custom_name:
            raise SystemExit(
                "Cells P2/P2b/P3 also require --custom-name <display name of the custom "
                "connection>, because model_keys use the display name rather than the stable slug."
            )
        # Both custom-provider cells take the same slug and the same model-key rewrite; P3 is
        # P2 on Daytona, so keeping them in one loop stops the two drifting apart.
        namespace = args.custom_name
        for custom_cell in selected_custom_cells:
            CELLS[custom_cell]["connection"]["slug"] = args.custom_slug
            # Send the FULL custom model key, not the bare model id: a bare id that also exists
            # in the shared catalog gets its provider inferred (F-017) before the named custom
            # connection can normalize, and the (inferred-provider, custom) pair check then
            # rejects the run. The `<slug>/custom/<model>` key is opaque to the catalog, matches
            # the secret's model_keys, and resolves to the `openai` family as designed.
            custom_model = CELLS[custom_cell]["model"]
            if not custom_model.startswith(f"{namespace}/custom/"):
                CELLS[custom_cell]["model"] = f"{namespace}/custom/{custom_model}"
    if args.mcp_url:
        global MCP_URL
        MCP_URL = args.mcp_url
    SUBSCRIPTION_SLUG = args.subscription_slug
    RUNNER_CONTAINER = args.runner_container
    SUBSCRIPTION_EXPIRE_CMD = args.subscription_expire_cmd
    SUBSCRIPTION_CACHE_WAIT = args.subscription_cache_wait
    SUBSCRIPTION_DB_CONTAINER = args.db_container
    SUBSCRIPTION_DB_NAME = args.db_name
    SUBSCRIPTION_DB_USER = args.db_user
    SUBSCRIPTION_STACK_ENV = args.stack_env
    SUBSCRIPTION_REDIS_CONTAINER = args.redis_container
    # The hosted cells run against a connection a HUMAN signed in. Resolve it once, before any
    # journey spends a turn, and skip the whole cell with the reason when it is absent or not
    # ready. Letting the journeys fail one by one would read as a broken release on a deployment
    # that simply has no hosted connection.
    cell_skip: dict[str, str] = {}
    hosted_selected = [cid for cid in cells if CELLS[cid].get("subscription")]
    if hosted_selected:
        for cid in hosted_selected:
            CELLS[cid]["connection"]["slug"] = SUBSCRIPTION_SLUG
        conn, why = hosted_connection()
        if not conn:
            reason = f"no hosted subscription connection to test: {why}"
        elif conn["login_state"] != "ready":
            reason = (
                f"the hosted connection {SUBSCRIPTION_SLUG!r} is {conn['login_state']!r}, not "
                "`ready`. A human must sign in again before these cells mean anything."
            )
        else:
            reason = ""
        if reason:
            for cid in hosted_selected:
                cell_skip[cid] = reason
    stamp = time.strftime("%Y%m%d-%H%M%S")
    outdir = RUNS / stamp
    outdir.mkdir(parents=True, exist_ok=True)

    results: dict = {}
    for cid in cells:
        cell = CELLS[cid]
        results[cid] = {"config": {k: v for k, v in cell.items()}, "journeys": {}}
        for jname in journeys:
            print(f"[{cid}] {jname} ... ", end="", flush=True)
            try:
                if cid in cell_skip:
                    r = {"pass": True, "skip": True, "why": cell_skip[cid]}
                else:
                    r = JOURNEYS[jname](cell)
            except Exception as e:  # a crash is a result, not a reason to lose the run
                r = {"pass": False, "why": f"driver exception: {type(e).__name__}: {e}"}
            results[cid]["journeys"][jname] = r
            verdict = "SKIP" if r.get("skip") else ("PASS" if r.get("pass") else "FAIL")
            print(verdict, f"— {redact(r.get('why', ''))[:90]}")
            # Redact at the boundary, never only at the source: a journey's own fields are
            # already masked, but the turn summaries it embeds are copied straight off the wire.
            (outdir / "results.json").write_text(
                json.dumps(redact_tree(results), indent=2)
            )

    lines = ["| cell | harness | sandbox | model | " + " | ".join(journeys) + " |"]
    lines.append("|" + "---|" * (4 + len(journeys)))
    for cid, r in results.items():
        c = r["config"]
        cellstr = [
            (
                "SKIP"
                if r["journeys"][j].get("skip")
                else ("PASS" if r["journeys"][j].get("pass") else "FAIL")
            )
            for j in journeys
        ]
        lines.append(
            f"| {cid} | {c['harness']} | {c['sandbox']} | {c['model']} | "
            + " | ".join(cellstr)
            + " |"
        )
    table = "\n".join(lines)
    if triggered:
        # A separate file, never a key inside results.json: that file is a flat cell -> result map
        # that the seeds and the failure scan both walk, and a non-cell entry in it would break
        # them.
        (outdir / "mandatory.json").write_text(
            json.dumps(redact_tree(triggered), indent=2)
        )
        table += "\n\nMandatory for this release, by path rule:\n\n"
        table += "| cell | run here | because this release changed |\n|---|---|---|\n"
        for cell, why in triggered.items():
            if cell in CELLS:
                here = "yes"
            elif cell == "session_control.py" and session_control_result:
                here = _session_control_result_label(session_control_result)
            else:
                here = "no — run it separately"
            table += f"| {cell} | {here} | {', '.join(why)} |\n"
        unrecorded_external_cells = [
            cell
            for cell in external_cells
            if not (cell == "session_control.py" and session_control_result)
        ]
        if unrecorded_external_cells:
            table += (
                "\nThis release is NOT green until every cell above marked "
                "`run it separately` has a recorded result.\n"
            )
    if triggered_journeys:
        # Its own file, never a key in mandatory.json: that file is a flat cell -> reasons map
        # the seeds and the failure scan walk, and a journey entry in it would break them.
        (outdir / "mandatory-journeys.json").write_text(
            json.dumps(redact_tree(triggered_journeys), indent=2)
        )
        table += "\n\nMandatory journeys for this release, by path rule:\n\n"
        table += "| journey | because this release changed |\n|---|---|\n"
        for journey, why in triggered_journeys.items():
            table += f"| {journey} | {', '.join(why)} |\n"
    # Everything this run prints or writes goes through `redact`, the summary included.
    table = redact(table)
    (outdir / "summary.md").write_text(table + "\n")
    print("\n" + table)
    print(f"\nresults: {outdir}")
    # A release gate that always exits 0 is invisible to CI and release automation: a real FAIL
    # must fail the process, not just print red text a human might not read.
    failed = any(
        not journey.get("skip") and not journey.get("pass")
        for cell in results.values()
        for journey in cell["journeys"].values()
    )
    standalone_failed = bool(
        session_control_result and session_control_result["status"] != "PASS"
    )
    return 1 if failed or standalone_failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
