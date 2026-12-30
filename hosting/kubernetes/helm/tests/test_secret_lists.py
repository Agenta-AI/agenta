# /// script
# requires-python = ">=3.11"
# dependencies = ["PyYAML>=6"]
# ///
"""Each workload gets exactly the platform Secret keys on its list.

The chart gives each workload only the keys of the platform Secret that
`secretAccess.keys.<workload>` lists. This test renders the chart once with every optional
secret turned on (tests/values/all-secrets.yaml) and compares the keys that each workload reads
with the exact set below. A key that a workload gets and that this file does not expect fails
the test, and so does an expected key that is missing. A change to a list in values.yaml must
therefore change this file too, so a reviewer sees it.

It also checks that:
- a workload gets a connection string only when its list has the password key of that string,
  also for a URI that the operator sets with the password inside it;
- the render fails when an operator's extraEnv reads a key that is not on the list, when envFrom
  pulls the whole platform Secret, or when a ...SecretRef setting points at a platform Secret key
  that is not on the list of a workload that reads it;
- secretAccess.enforce: false turns those render failures off, but not the lists.

Run: uv run hosting/kubernetes/helm/tests/test_secret_lists.py
Requires the `helm` binary on PATH.
"""

from __future__ import annotations

import base64
import json
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

import yaml

CHART_DIR = Path(__file__).resolve().parents[1]
VALUES = CHART_DIR / "tests" / "values" / "all-secrets.yaml"

# The keys of the legacy flat maps that tests/values/all-secrets.yaml sets.
LEGACY_OAUTH = {"OKTA_OAUTH_CLIENT_SECRET"}

# Exact platform Secret keys per workload, keyed by the app.kubernetes.io/component label.
EXPECTED: dict[str, set[str]] = {
    "api": {
        "AGENTA_MAINTENANCE_KEY",
        "AGENTA_AI_SERVICES_API_KEY",
        "AGENTA_AI_SERVICES_REFINE_PROMPT_KEY",
        "AGENTA_AUTH_KEY",
        "AGENTA_CRYPT_KEY",
        "AGENTA_RUNNER_TOKEN",
        "AGENTA_SECRET_TOKEN_KEY",
        "AGENTA_SERVICES_INTERNAL_KEY",
        "AGENTA_STORE_ACCESS_KEY",
        "AGENTA_STORE_JWT_PRIVATE_KEY",
        "AGENTA_STORE_SECRET_KEY",
        "AGENTA_STORE_SIGNING_KEY",
        "CLOUDFLARE_TURNSTILE_SECRET_KEY",
        "COMPOSIO_API_KEY",
        "COMPOSIO_ORG_API_KEY",
        "DAYTONA_API_KEY",
        "GITHUB_OAUTH_CLIENT_ID",
        "GITHUB_OAUTH_CLIENT_SECRET",
        "GOOGLE_OAUTH_CLIENT_ID",
        "GOOGLE_OAUTH_CLIENT_SECRET",
        "LOOPS_API_KEY",
        "POSTGRES_PASSWORD",
        "REDIS_DURABLE_PASSWORD",
        "REDIS_VOLATILE_PASSWORD",
        "SENDGRID_API_KEY",
        "SMTP_PASSWORD",
        "SUPERTOKENS_API_KEY",
    }
    | LEGACY_OAUTH,
    "worker-streams": {
        "AGENTA_RUNNER_TOKEN",
        "AGENTA_AUTH_KEY",
        "AGENTA_CRYPT_KEY",
        "AGENTA_SECRET_TOKEN_KEY",
        "AGENTA_STORE_ACCESS_KEY",
        "AGENTA_STORE_JWT_PRIVATE_KEY",
        "AGENTA_STORE_SECRET_KEY",
        "AGENTA_STORE_SIGNING_KEY",
        "POSTGRES_PASSWORD",
        "REDIS_DURABLE_PASSWORD",
        "REDIS_VOLATILE_PASSWORD",
        "SENDGRID_API_KEY",
        "SMTP_PASSWORD",
    },
    "worker-queues": {
        "AGENTA_RUNNER_TOKEN",
        "AGENTA_AUTH_KEY",
        "AGENTA_CRYPT_KEY",
        "AGENTA_SECRET_TOKEN_KEY",
        "AGENTA_STORE_ACCESS_KEY",
        "AGENTA_STORE_JWT_PRIVATE_KEY",
        "AGENTA_STORE_SECRET_KEY",
        "AGENTA_STORE_SIGNING_KEY",
        "POSTGRES_PASSWORD",
        "REDIS_DURABLE_PASSWORD",
        "REDIS_VOLATILE_PASSWORD",
        "SENDGRID_API_KEY",
        "SMTP_PASSWORD",
    },
    "cron": {"AGENTA_MAINTENANCE_KEY"},
    "alembic": {"AGENTA_CRYPT_KEY", "POSTGRES_PASSWORD", "REDIS_VOLATILE_PASSWORD"},
    "runner": {"DAYTONA_API_KEY", "AGENTA_RUNNER_TOKEN"},
    "supertokens": {"POSTGRES_PASSWORD", "SUPERTOKENS_API_KEY"},
    "redis-volatile": {"REDIS_VOLATILE_PASSWORD"},
    "redis-durable": {"REDIS_DURABLE_PASSWORD"},
    "seaweedfs": {
        "AGENTA_STORE_ACCESS_KEY",
        "AGENTA_STORE_SECRET_KEY",
        "AGENTA_STORE_SIGNING_KEY",
    },
}

EXPECTED["services"] = {
    "AGENTA_RUNNER_TOKEN",
    "AGENTA_SERVICES_INTERNAL_KEY",
    "ANTHROPIC_API_KEY",
    "DAYTONA_API_KEY",
    "GROQ_API_KEY",
    "OPENAI_API_KEY",
}

EXPECTED["web-mobile"] = {
    "CLOUDFLARE_TURNSTILE_SECRET_KEY",
    "COMPOSIO_API_KEY",
    "SENDGRID_API_KEY",
} | LEGACY_OAUTH

# The default lists of services and web, entry by entry: a key added to a list fails here even
# when no template reads it.
DEFAULT_LISTS = {
    "services": {
        "AGENTA_RUNNER_TOKEN",
        "AGENTA_SERVICES_INTERNAL_KEY",
        "DAYTONA_API_KEY",
        "secrets.llmProviders",
    },
    "webMobile": {
        "APPLE_KEY_ID",
        "APPLE_OAUTH_CLIENT_ID",
        "APPLE_OAUTH_CLIENT_SECRET",
        "APPLE_PRIVATE_KEY",
        "APPLE_TEAM_ID",
        "AZURE_AD_DIRECTORY_ID",
        "AZURE_AD_OAUTH_CLIENT_ID",
        "AZURE_AD_OAUTH_CLIENT_SECRET",
        "BITBUCKET_OAUTH_CLIENT_ID",
        "BITBUCKET_OAUTH_CLIENT_SECRET",
        "BOXY_SAML_OAUTH_CLIENT_ID",
        "BOXY_SAML_OAUTH_CLIENT_SECRET",
        "BOXY_SAML_URL",
        "CLOUDFLARE_TURNSTILE_SECRET_KEY",
        "COMPOSIO_API_KEY",
        "DISCORD_OAUTH_CLIENT_ID",
        "DISCORD_OAUTH_CLIENT_SECRET",
        "FACEBOOK_OAUTH_CLIENT_ID",
        "FACEBOOK_OAUTH_CLIENT_SECRET",
        "GITHUB_OAUTH_CLIENT_ID",
        "GITHUB_OAUTH_CLIENT_SECRET",
        "GITLAB_OAUTH_CLIENT_ID",
        "GITLAB_OAUTH_CLIENT_SECRET",
        "GOOGLE_OAUTH_CLIENT_ID",
        "GOOGLE_OAUTH_CLIENT_SECRET",
        "GOOGLE_WORKSPACES_OAUTH_CLIENT_ID",
        "GOOGLE_WORKSPACES_OAUTH_CLIENT_SECRET",
        "LINKEDIN_OAUTH_CLIENT_ID",
        "LINKEDIN_OAUTH_CLIENT_SECRET",
        "OKTA_DOMAIN",
        "OKTA_OAUTH_CLIENT_ID",
        "OKTA_OAUTH_CLIENT_SECRET",
        "SENDGRID_API_KEY",
        "TWITTER_OAUTH_CLIENT_ID",
        "TWITTER_OAUTH_CLIENT_SECRET",
        "secrets.oauth",
    },
}

WORKLOAD_KINDS = {"Deployment", "StatefulSet", "Job"}

POSTGRES_URIS = {
    "POSTGRES_URI_CORE",
    "POSTGRES_URI_TRACING",
    "POSTGRES_URI_SUPERTOKENS",
}
REDIS_URIS = {"REDIS_URI", "REDIS_URI_VOLATILE", "REDIS_URI_DURABLE"}
SHARED_URIS = POSTGRES_URIS | REDIS_URIS
# The SuperTokens core's own name for its database URI.
# POSTGRES_URI is the legacy name the EE migration utilities still read.
CONNECTION_STRINGS = SHARED_URIS | {"POSTGRESQL_CONNECTION_URI", "POSTGRES_URI"}

# Connection-string variables per workload. A connection string carries a password (a
# reference to the password key, or the password itself in an operator URI), so a workload gets
# it only when its list has the password key.
EXPECTED_CONNECTION_STRINGS: dict[str, set[str]] = {
    "api": SHARED_URIS,
    "services": set(),
    "worker-streams": SHARED_URIS,
    "worker-queues": SHARED_URIS,
    # An EE data migration takes a lock in the volatile Redis.
    "alembic": POSTGRES_URIS | {"REDIS_URI", "REDIS_URI_VOLATILE"},
    "cron": set(),
    "supertokens": {"POSTGRESQL_CONNECTION_URI"},
}

# values key -> component label, for every workload with a list.
WORKLOADS = {
    "api": "api",
    "services": "services",
    "workerStreams": "worker-streams",
    "workerQueues": "worker-queues",
    "cron": "cron",
    "alembic": "alembic",
    "webMobile": "web-mobile",
    "agentRunner": "runner",
    "supertokens": "supertokens",
}

# Only optional entries may be removed silently. Test required entries separately.
NARROWED_OUT = [
    {
        "api": "SMTP_PASSWORD",
        "services": "OPENAI_API_KEY",
        "workerStreams": "SMTP_PASSWORD",
        "workerQueues": "SMTP_PASSWORD",
        "webMobile": "SENDGRID_API_KEY",
        "agentRunner": "DAYTONA_API_KEY",
    },
]

# Names the legacy maps may stand for.
IDENTITY_KEY = re.compile(
    r"^(APPLE|AZURE_AD|BITBUCKET|BOXY_SAML|DISCORD|FACEBOOK|GITHUB|GITLAB|GOOGLE"
    r"|GOOGLE_WORKSPACES|LINKEDIN|OKTA|TWITTER)_"
)
PROVIDER_KEYS = {
    f"{p}_API_KEY"
    for p in (
        "ALEPHALPHA ANTHROPIC ANYSCALE COHERE DEEPINFRA GEMINI GROQ MINIMAX MISTRAL OPENAI"
        " OPENROUTER PERPLEXITYAI TOGETHERAI XAI"
    ).split()
}

BACKEND = [
    "AGENTA_AUTH_KEY",
    "AGENTA_CRYPT_KEY",
    "AGENTA_SECRET_TOKEN_KEY",
    "POSTGRES_PASSWORD",
    "REDIS_VOLATILE_PASSWORD",
    "REDIS_DURABLE_PASSWORD",
    "AGENTA_RUNNER_TOKEN",
]
REQUIRED_KEYS = {
    "agentRunner": ["AGENTA_RUNNER_TOKEN"],
    "api": BACKEND
    + [
        "AGENTA_SERVICES_INTERNAL_KEY",
        "AGENTA_ADMIN_KEY",
        "AGENTA_MAINTENANCE_KEY",
        "SUPERTOKENS_API_KEY",
        "CLOUDFLARE_TURNSTILE_SECRET_KEY",
        "COMPOSIO_ORG_API_KEY",
    ],
    "webMobile": ["CLOUDFLARE_TURNSTILE_SECRET_KEY"],
    "workerStreams": BACKEND,
    "workerQueues": BACKEND,
    "services": ["AGENTA_RUNNER_TOKEN", "AGENTA_SERVICES_INTERNAL_KEY"],
    "cron": ["AGENTA_MAINTENANCE_KEY"],
    "alembic": ["AGENTA_CRYPT_KEY", "POSTGRES_PASSWORD", "REDIS_VOLATILE_PASSWORD"],
    "supertokens": ["POSTGRES_PASSWORD", "SUPERTOKENS_API_KEY"],
}


def effective_lists() -> dict[str, list[str]]:
    """The lists the test render uses: values.yaml, then tests/values/all-secrets.yaml."""
    lists = yaml.safe_load((CHART_DIR / "values.yaml").read_text())["secretAccess"][
        "keys"
    ]
    test_lists = (yaml.safe_load(VALUES.read_text()).get("secretAccess") or {}).get(
        "keys"
    )
    lists.update(test_lists or {})
    return {name: list(keys) for name, keys in lists.items()}


def render_notes(extra_args: list[str]) -> str:
    """Render templates/NOTES.txt without a cluster.

    helm template skips NOTES.txt and helm install --dry-run asks a cluster for its
    version, so render a copy of the chart where NOTES.txt is a named template that a
    probe manifest includes.
    """
    with tempfile.TemporaryDirectory() as tmp:
        chart = Path(tmp) / "chart"
        shutil.copytree(CHART_DIR, chart, ignore=shutil.ignore_patterns("tests"))
        notes = chart / "templates" / "NOTES.txt"
        (chart / "templates" / "_notes_probe.tpl").write_text(
            '{{- define "notesProbe" -}}\n' + notes.read_text() + "\n{{- end }}\n"
        )
        notes.unlink()
        (chart / "templates" / "notes-probe.yaml").write_text(
            'notes: {{ include "notesProbe" . | toJson }}\n'
        )
        result = subprocess.run(
            ["helm", "template", "secret-lists-test", str(chart), "-f", str(VALUES)]
            + [*extra_args, "--show-only", "templates/notes-probe.yaml"],
            capture_output=True,
            text=True,
        )
    if result.returncode != 0:
        return ""
    return (yaml.safe_load(result.stdout) or {}).get("notes", "")


def helm_template(extra_args: list[str]) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [
            "helm",
            "template",
            "secret-lists-test",
            str(CHART_DIR),
            "-f",
            str(VALUES),
            *extra_args,
        ],
        capture_output=True,
        text=True,
    )


def render(extra_args: list[str] | None = None) -> list[dict]:
    result = helm_template(extra_args or [])
    if result.returncode != 0:
        raise AssertionError(f"helm template failed:\n{result.stderr}")
    return [doc for doc in yaml.safe_load_all(result.stdout) if doc]


def platform_secret_name(docs: list[dict]) -> str:
    for doc in docs:
        if doc.get("kind") == "Secret" and "AGENTA_AUTH_KEY" in (
            doc.get("stringData") or {}
        ):
            return doc["metadata"]["name"]
    raise AssertionError("no platform Secret in the rendered chart")


def workload_containers(docs: list[dict]) -> dict[str, list[dict]]:
    """Containers of each chart workload, by component label."""
    out: dict[str, list[dict]] = {}
    for doc in docs:
        if doc.get("kind") not in WORKLOAD_KINDS:
            continue
        component = doc["metadata"].get("labels", {}).get("app.kubernetes.io/component")
        if not component:
            continue
        spec = doc["spec"]["template"]["spec"]
        out[component] = spec.get("containers", []) + spec.get("initContainers", [])
    return out


def connection_strings_per_workload(docs: list[dict]) -> dict[str, set[str]]:
    out: dict[str, set[str]] = {}
    for component, containers in workload_containers(docs).items():
        out[component] = {
            entry["name"]
            for container in containers
            for entry in container.get("env") or []
            if entry.get("name") in CONNECTION_STRINGS
        }
    return out


def compare_connection_strings(rendered: dict[str, set[str]], label: str) -> list[str]:
    failures: list[str] = []
    for component, expected in sorted(EXPECTED_CONNECTION_STRINGS.items()):
        got = rendered.get(component)
        if got is None:
            failures.append(f"{label}: {component} not rendered")
            continue
        for name in sorted(got - expected):
            failures.append(
                f"{label}: {component} gets {name}, but its list lacks the password key"
            )
        for name in sorted(expected - got):
            failures.append(f"{label}: {component} does not get {name}")
    return failures


def keys_per_workload(docs: list[dict]) -> dict[str, set[str]]:
    """Platform Secret keys that each chart workload reads, by component label.

    Workloads from subcharts (the bundled Postgres) have no component label of ours and use
    their own Secret, so they are skipped.
    """
    secret = platform_secret_name(docs)
    out: dict[str, set[str]] = {}
    for doc in docs:
        if doc.get("kind") not in WORKLOAD_KINDS:
            continue
        component = doc["metadata"].get("labels", {}).get("app.kubernetes.io/component")
        if component not in EXPECTED:
            continue
        spec = doc["spec"]["template"]["spec"]
        keys: set[str] = set()
        for container in spec.get("containers", []) + spec.get("initContainers", []):
            for entry in container.get("env") or []:
                ref = (entry.get("valueFrom") or {}).get("secretKeyRef")
                if ref and ref.get("name") == secret:
                    keys.add(ref["key"])
            for source in container.get("envFrom") or []:
                if (source.get("secretRef") or {}).get("name") == secret:
                    keys.add("<the whole platform Secret, through envFrom>")
        out[component] = keys
    return out


def compare(rendered: dict[str, set[str]]) -> list[str]:
    failures: list[str] = []
    for component, expected in sorted(EXPECTED.items()):
        if component not in rendered:
            failures.append(f"{component}: workload not rendered")
            continue
        got = rendered[component]
        for key in sorted(got - expected):
            failures.append(f"{component} gets {key}, which is not on its list")
        for key in sorted(expected - got):
            failures.append(f"{component} does not get {key}, which its list expects")
    return failures


def render_must_fail(
    extra_args: list[str], expected_text: str, label: str
) -> list[str]:
    result = helm_template(extra_args)
    if result.returncode == 0:
        return [f"{label}: the render passed, but it must fail"]
    if expected_text not in result.stderr:
        return [
            f"{label}: the render failed for another reason:\n{result.stderr.strip()}"
        ]
    return []


def check_required_inputs(docs: list[dict]) -> None:
    """Exercise the connected render path with only Kubernetes lookup stubbed."""
    platform = platform_secret_name(docs)
    data = next(
        doc["stringData"]
        for doc in docs
        if doc["kind"] == "Secret" and doc["metadata"]["name"] == platform
    )
    with tempfile.TemporaryDirectory() as tmp:
        chart = Path(tmp) / "chart"
        shutil.copytree(CHART_DIR, chart, ignore=shutil.ignore_patterns("tests"))
        template = chart / "templates/required-inputs.yaml"
        template.write_text(
            template.read_text()
            .replace(
                'lookup "v1" "ConfigMap" $.Release.Namespace $ref.name',
                'get ($.Files.Get "lookup.json" | fromJson) $ref.name | default dict',
            )
            .replace(
                'lookup "v1" "Secret" $.Release.Namespace $name',
                'get ($.Files.Get "lookup.json" | fromJson) $name | default dict',
            )
        )

        admin_key = {"AGENTA_ADMIN_KEY": "a" * 40}

        def check(
            settings,
            error=None,
            *,
            existing=None,
            connection=None,
            config=None,
            admin=admin_key,
        ):
            secrets = {"connection": connection or {}, "admin-key": admin}
            if existing is not None:
                secrets[platform] = existing
                settings += [
                    f"secrets.existingSecret={platform}",
                    f"global.postgresql.auth.existingSecret={platform}",
                    "secrets.existingAdminKeySecret=admin-key",
                    "postgresql.auth.usePasswordFiles=false",
                ]
            (chart / "lookup.json").write_text(
                json.dumps(
                    {
                        name: {
                            "data": {
                                k: base64.b64encode(v.encode()).decode()
                                for k, v in values.items()
                            }
                        }
                        for name, values in secrets.items()
                    }
                    | {"config": {"data": config or {}}}
                )
            )
            result = subprocess.run(
                [
                    "helm",
                    "template",
                    "secret-lists-test",
                    str(chart),
                    "-f",
                    str(VALUES),
                    "--is-upgrade",
                    "--set-string",
                    "global.postgresql.auth.password=fixture",
                    "--api-versions",
                    "v1/Secret",
                    "--api-versions",
                    "v1/ConfigMap",
                    *[
                        arg
                        for setting in settings
                        # The chart schema takes only a boolean for this switch.
                        for arg in (
                            "--set"
                            if setting.startswith(
                                ("secrets.lookupEnabled=", "postgresql.auth.usePass")
                            )
                            else "--set-string",
                            setting,
                        )
                    ],
                ],
                capture_output=True,
                text=True,
            )
            if error:
                assert result.returncode and error in result.stderr, error
                assert "!s3n!" not in result.stderr
            else:
                assert result.returncode == 0, "valid upgrade failed"

        check([], existing=data)
        for key, field in (
            ("AGENTA_AUTH_KEY", "authKey"),
            ("AGENTA_CRYPT_KEY", "cryptKey"),
            ("AGENTA_SERVICES_INTERNAL_KEY", "servicesInternalKey"),
        ):
            for value in ("   ", " replace-me "):
                check([f"agenta.{field}={value}"], key)
                check([], key, existing=data | {key: value})
        # The API does not start without the two keys of its private port and the key of
        # the secret tokens.
        for key in ("AGENTA_MAINTENANCE_KEY", "AGENTA_SECRET_TOKEN_KEY"):
            without_key = {k: v for k, v in data.items() if k != key}
            check([], f"key {key}", existing=without_key)
            placeholder = data | {key: "replace-me"}
            check([], f"invalid {key}", existing=placeholder)
        check([], "admin-key key AGENTA_ADMIN_KEY", existing=data, admin={})
        placeholder = {"AGENTA_ADMIN_KEY": "replace-me"}
        check([], "invalid AGENTA_ADMIN_KEY", existing=data, admin=placeholder)
        cf = "CLOUDFLARE_TURNSTILE_SECRET_KEY"
        check([], cf, existing={k: v for k, v in data.items() if k != cf})
        disabled = ["cloudflare.turnstile.siteKey=", "cloudflare.turnstile.secretKey="]
        check(disabled)
        for workload in ("api", "webMobile"):
            check(
                disabled
                + [
                    f"{workload}.extraEnv[0].name={cf}",
                    f"{workload}.extraEnv[0].value=!s3n!",
                    f"{workload}.extraEnv[1].name=CLOUDFLARE_TURNSTILE_SITE_KEY",
                    f"{workload}.extraEnv[1].value=site",
                ],
                "CLOUDFLARE_TURNSTILE",
            )
        uri = [
            "api.extraEnv[0].name=POSTGRES_URI_CORE",
            "api.extraEnv[0].valueFrom.secretKeyRef.name=connection",
            "api.extraEnv[0].valueFrom.secretKeyRef.key=uri",
        ]
        check(["api.env.POSTGRES_URI_CORE=postgresql://db/core"])
        check(["api.env.POSTGRES_URI_TRACING=$(POSTGRES_URI_CORE)"])
        check(
            [
                "api.env.DB_HOST=db",
                "api.env.POSTGRES_URI_CORE=postgresql://$$(DB_HOST)/core",
            ],
            "POSTGRES_URI_CORE",
        )
        check(["api.env.POSTGRES_URI_CORE=!s3n!"], "POSTGRES_URI_CORE")
        check(["api.env.POSTGRES_URI_CORE=postgresql://user:pa$(ss@db/core"])
        check(
            [
                uri[0],
                "api.extraEnv[0].value=postgresql://user:$(POSTGRES_PASSWORD)@db/core",
            ]
        )
        check(
            [
                "api.env.DB-$(HOST=db",
                "api.env.POSTGRES_URI_CORE=postgresql://$(DB-$(HOST)/core",
            ]
        )
        check(
            ["api.env.POSTGRES_URI_CORE=postgresql://$(MISSING)/core"],
            "POSTGRES_URI_CORE",
        )
        config_uri = [
            uri[0],
            "api.extraEnv[0].valueFrom.configMapKeyRef.name=config",
            "api.extraEnv[0].valueFrom.configMapKeyRef.key=uri",
        ]
        check(
            [
                uri[0],
                "api.extraEnv[0].value=postgresql://user:$(AGENTA_SERVICES_INTERNAL_KEY)@db/core",
            ]
        )
        check(
            [
                "workerQueues.extraEnv[0].name=POSTGRES_URI_CORE",
                "workerQueues.extraEnv[0].value=postgresql://user:$(AGENTA_RUNNER_TOKEN)@db/core",
            ]
        )
        optional = [
            "api.extraEnv[0].name=DB_PASSWORD",
            "api.extraEnv[0].valueFrom.secretKeyRef.name=connection",
            "api.extraEnv[0].valueFrom.secretKeyRef.key=password",
            "api.extraEnv[1].name=POSTGRES_URI_CORE",
            "api.extraEnv[1].value=postgresql://user:$(DB_PASSWORD)@db/core",
        ]
        check(optional)
        check(
            optional + ["api.extraEnv[0].valueFrom.secretKeyRef.optional=true"],
            "POSTGRES_URI_CORE",
        )
        check(config_uri, config={"uri": "postgresql://db/core"})
        check(config_uri + ["secrets.lookupEnabled=false"])
        check(config_uri, "POSTGRES_URI_CORE")
        check(config_uri, "POSTGRES_URI_CORE", config={"uri": "!s3n!"})
        check(uri, connection={"uri": "postgresql://db/core"})
        check(uri, "key uri")
        for value in ("!s3n!", "postgresql://$(UNRESOLVED)@db/core"):
            check(uri, "POSTGRES_URI_CORE", connection={"uri": value})


def collect_failures() -> list[str]:
    docs = render()
    check_required_inputs(docs)
    failures = compare(keys_per_workload(docs))
    defaults = yaml.safe_load((CHART_DIR / "values.yaml").read_text())["secretAccess"]
    for name, expected in DEFAULT_LISTS.items():
        wanted = expected | (PROVIDER_KEYS if name == "services" else set())
        if set(defaults["keys"][name]) != wanted:
            failures.append(f"the default {name} list changed")
    for key in sorted(PROVIDER_KEYS & set(defaults["keys"]["api"])):
        failures.append(f"the default api list has the model provider key {key}")
    workloads = workload_containers(docs)
    core = {c["name"]: c for c in workloads["supertokens"]}
    assert not core["wait-for-postgres"].get("env")
    for container in ("check-api-key", "supertokens"):
        env = {e["name"]: e for e in core[container]["env"]}
        assert env["API_KEYS"]["valueFrom"]["secretKeyRef"] == {
            "name": platform_secret_name(docs),
            "key": "SUPERTOKENS_API_KEY",
        }
        if container == "check-api-key":
            assert set(env) == {"API_KEYS"}
    for component in ("api", "web-mobile"):
        env = {e["name"]: e for e in workloads[component][0]["env"]}
        assert not env["CLOUDFLARE_TURNSTILE_SECRET_KEY"]["valueFrom"][
            "secretKeyRef"
        ].get("optional")
    for component in ("worker-streams", "worker-queues"):
        env = {e["name"]: e for e in workloads[component][0]["env"]}
        assert env["AGENTA_RUNNER_INTERNAL_URL"]["value"]
    for setting, name in [
        ("supertokens.apiKey=short", "supertokens.apiKey is not a valid"),
        ("api.env.AGENTA_CRYPT_KEY=override", "AGENTA_CRYPT_KEY"),
        (
            "supertokens.extraEnv[0].name=API_KEYS,supertokens.extraEnv[0].value=other",
            "API_KEYS",
        ),
        (
            "agentRunner.providers.enabled={daytona},agentRunner.providers.daytona.apiKeySecretRef=null",
            "apiKeySecretRef",
        ),
    ]:
        failures += render_must_fail(["--set", setting], name, setting)
    external = [
        "--set",
        "agentRunner.auth.tokenSecretRef.name=external,agentRunner.auth.tokenSecretRef.key=runner-key",
    ]
    render(external)
    failures += render_must_fail(
        external + ["--api-versions", "v1/Secret"],
        "external key runner-key",
        "unresolved external token",
    )
    failures += compare_connection_strings(
        connection_strings_per_workload(docs), "chart connection strings"
    )

    # An operator URI can hold the password as plain text. The same rule applies to it.
    operator_uris = [
        "--set",
        "postgresql.enabled=false",
        "--set",
        "postgresql.external.uriCore=postgresql+asyncpg://agenta:placeholder@db.example.com:5432/core",
        "--set",
        "postgresql.external.uriTracing=postgresql+asyncpg://agenta:placeholder@db.example.com:5432/tracing",
        "--set",
        "postgresql.external.uriSupertokens=postgresql://agenta:placeholder@db.example.com:5432/st",
        "--set",
        "redisVolatile.enabled=false",
        "--set",
        "redisVolatile.external.uri=redis://:placeholder@redis.example.com:6379/0",
        "--set",
        "redisDurable.enabled=false",
        "--set",
        "redisDurable.external.uri=redis://:placeholder@redis.example.com:6381/0",
    ]
    failures += compare_connection_strings(
        connection_strings_per_workload(render(operator_uris)), "operator URIs"
    )

    external_db = render(operator_uris + ["--set", "postgres.password="])
    for component in ("api", "alembic", "supertokens"):
        for container in workload_containers(external_db)[component]:
            assert all(
                e["name"] != "POSTGRES_PASSWORD" for e in container.get("env", [])
            )
    render(
        operator_uris
        + ["--set", "postgresql.external.uriCore=postgresql://user:pa${ss@db/core"]
    )
    for token in ("$(UNRESOLVED)", "${DB_PASSWORD}", "$$(POSTGRES_PASSWORD)"):
        failures += render_must_fail(
            operator_uris
            + ["--set", f"postgresql.external.uriCore=postgresql://{token}@db/core"],
            "Unresolved component",
            "unresolved external URI",
        )
    # extraEnv that reads an unlisted platform Secret key fails the render.
    failures += render_must_fail(
        [
            "--set",
            "cron.extraEnv[0].name=AGENTA_CRYPT_KEY",
            "--set",
            "cron.extraEnv[0].valueFrom.secretKeyRef.name=secret-lists-test-agenta",
            "--set",
            "cron.extraEnv[0].valueFrom.secretKeyRef.key=AGENTA_CRYPT_KEY",
        ],
        "cron.extraEnv reads AGENTA_CRYPT_KEY",
        "unlisted key in extraEnv",
    )

    # envFrom with the whole platform Secret fails the render.
    env_from = ["--set", "webMobile.envFrom[0].secretRef.name=secret-lists-test-agenta"]
    failures += render_must_fail(
        env_from,
        "webMobile.envFrom pulls the whole platform Secret",
        "envFrom of the Secret",
    )

    # A ...SecretRef setting that points at an unlisted platform Secret key fails the render.
    daytona_ref = [
        "--set",
        "agentRunner.providers.daytona.apiKeySecretRef.key=AGENTA_CRYPT_KEY",
    ]
    failures += render_must_fail(
        daytona_ref,
        "agentRunner.providers.daytona.apiKeySecretRef reads AGENTA_CRYPT_KEY",
        "unlisted key in the runner's Daytona key setting",
    )
    # The runner token is read by the runner, the api and services: all three lists count.
    failures += render_must_fail(
        [
            "--set",
            "agentRunner.auth.tokenSecretRef.name=secret-lists-test-agenta",
            "--set",
            "agentRunner.auth.tokenSecretRef.key=AGENTA_CRYPT_KEY",
        ],
        "secretAccess.keys.agentRunner must list AGENTA_CRYPT_KEY",
        "unlisted key in the runner token setting",
    )
    # A ref to another Secret is not the platform Secret, so the lists do not apply.
    result = helm_template(
        [
            "--set",
            "agentRunner.providers.daytona.apiKeySecretRef.name=agenta-runner-daytona",
            "--set",
            "agentRunner.providers.daytona.apiKeySecretRef.key=api-key",
        ]
    )
    if result.returncode != 0:
        failures.append(
            f"a ref to another Secret fails the render:\n{result.stderr.strip()}"
        )

    # Narrow every list by one key the chart adds by default: the key must leave the workload.
    # This fails when a template stops passing its chart-built entries through the filter.
    lists = effective_lists()

    def without(name: str, key: str) -> list[str]:
        assert key in lists[name], f"test setup: {key} is not on the {name} list"
        kept = [k for k in lists[name] if k != key]
        return ["--set-json", f"secretAccess.keys.{name}={json.dumps(kept)}"]

    # With enforce false, so the filter alone does the work (the runner's Daytona setting would
    # otherwise fail the render first).
    for narrowed_out in NARROWED_OUT:
        narrowed: list[str] = ["--set", "secretAccess.enforce=false"]
        for name, key in narrowed_out.items():
            narrowed += without(name, key)
        narrowed_keys = keys_per_workload(render(narrowed))
        for name, key in sorted(narrowed_out.items()):
            label = WORKLOADS[name]
            if narrowed_keys.get(label) != EXPECTED[label] - {key}:
                failures.append(
                    f"narrowed lists: {label} does not get its list without {key}"
                )

    render(
        without("workerQueues", "AGENTA_AUTH_KEY")
        + ["--set", "workerQueues.enabled=false"]
    )
    render(
        without("alembic", "REDIS_VOLATILE_PASSWORD") + ["--set", "agenta.license=oss"]
    )
    render(
        without("supertokens", "POSTGRES_PASSWORD")
        + [
            "--set",
            "supertokens.enabled=false,supertokens.external.uri=http://external",
        ]
    )
    for enforce in ("true", "false"):
        mode = ["--set", f"secretAccess.enforce={enforce}"]
        for name, keys in REQUIRED_KEYS.items():
            for key in keys:
                failures += render_must_fail(
                    without(name, key) + mode,
                    f"secretAccess.keys.{name} must list {key}",
                    f"{name} without {key}, enforce={enforce}",
                )
        for provider in ("inprocess", " DayTona "):
            failures += render_must_fail(
                mode
                + [
                    "--set",
                    "agentRunner.providers.enabled={local," + provider + "}",
                    "--set-string",
                    "daytona.apiKey=   ",
                ],
                "DAYTONA_API_KEY",
                "blank Daytona key",
            )
        daytona = mode + ["--set", "agentRunner.providers.enabled={daytona}"]
        enabled = workload_containers(render(daytona))["runner"][0]
        credential = next(
            e for e in enabled["env"] if e["name"] == "AGENTA_RUNNER_DAYTONA_API_KEY"
        )
        assert not credential["valueFrom"]["secretKeyRef"].get("optional")
        failures += render_must_fail(
            daytona + without("agentRunner", "DAYTONA_API_KEY"),
            "secretAccess.keys.agentRunner",
            "filtered Daytona credential",
        )
        failures += render_must_fail(
            daytona + ["--set", "daytona.apiKey="],
            "DAYTONA_API_KEY",
            "missing generated Daytona credential",
        )
        render(
            daytona
            + ["--set", "agentRunner.providers.daytona.apiKeySecretRef.name=external"]
        )
    for field in ("siteKey", "secretKey"):
        failures += render_must_fail(
            ["--set", f"cloudflare.turnstile.{field}="],
            "CLOUDFLARE_TURNSTILE",
            f"missing {field}",
        )
    # Callers of a runner outside this chart need the token too.
    failures += render_must_fail(
        without("services", "AGENTA_RUNNER_TOKEN")
        + ["--set", "agentRunner.enabled=false"]
        + ["--set", "agentRunner.externalUrl=http://runner.example.com"]
        + ["--set", "secretAccess.enforce=false"],
        "secretAccess.keys.services must list AGENTA_RUNNER_TOKEN",
        "external runner, services without the token",
    )
    # Each workload calls the check: an extraEnv read of an unlisted key fails for each one.
    for name in WORKLOADS:
        failures += render_must_fail(
            [
                "--set",
                f"{name}.extraEnv[0].name=UNLISTED_TEST_KEY",
                "--set",
                f"{name}.extraEnv[0].valueFrom.secretKeyRef.name=secret-lists-test-agenta",
                "--set",
                f"{name}.extraEnv[0].valueFrom.secretKeyRef.key=UNLISTED_TEST_KEY",
            ],
            f"{name}.extraEnv reads UNLISTED_TEST_KEY",
            f"unlisted key in {name}.extraEnv",
        )

    # Setting a connection string is a read of its password key.
    failures += render_must_fail(
        ["--set", "cron.env.POSTGRES_URI_CORE=postgresql://agenta:placeholder@db/core"],
        "cron sets POSTGRES_URI_CORE",
        "connection string in env",
    )
    failures += render_must_fail(
        ["--set", "cron.env.POSTGRES_URI=postgresql://agenta:placeholder@db/core"],
        "cron sets POSTGRES_URI",
        "legacy connection string in env",
    )
    failures += render_must_fail(
        [
            "--set",
            "cron.extraEnv[0].name=REDIS_URI_DURABLE",
            "--set",
            "cron.extraEnv[0].value=redis://:placeholder@redis:6381/0",
        ],
        "cron sets REDIS_URI_DURABLE",
        "connection string in extraEnv",
    )

    # The bundled database's own Secret holds POSTGRES_PASSWORD too.
    failures += render_must_fail(
        [
            "--set",
            "cron.extraEnv[0].name=POSTGRES_PASSWORD",
            "--set",
            "cron.extraEnv[0].valueFrom.secretKeyRef.name=secret-lists-test-pgauth",
            "--set",
            "cron.extraEnv[0].valueFrom.secretKeyRef.key=POSTGRES_PASSWORD",
        ],
        "cron.extraEnv reads POSTGRES_PASSWORD from the Secret secret-lists-test-pgauth",
        "database password from the bundled database's Secret",
    )

    # envFrom of the bundled database's Secret, or a ...SecretRef to it, is a read of
    # POSTGRES_PASSWORD.
    failures += render_must_fail(
        ["--set", "cron.envFrom[0].secretRef.name=secret-lists-test-pgauth"],
        "cron.envFrom pulls the Secret secret-lists-test-pgauth",
        "envFrom of the bundled database's Secret",
    )

    # The admin key's own Secret is a read of AGENTA_ADMIN_KEY.
    admin_secret = "secret-lists-test-agenta-admin-key"
    failures += render_must_fail(
        ["--set", f"workerStreams.envFrom[0].secretRef.name={admin_secret}"],
        f"workerStreams.envFrom pulls the Secret {admin_secret}",
        "envFrom of the admin key's Secret",
    )
    failures += render_must_fail(
        [
            "--set",
            "workerStreams.extraEnv[0].name=OTHER_NAME",
            "--set",
            f"workerStreams.extraEnv[0].valueFrom.secretKeyRef.name={admin_secret}",
            "--set",
            "workerStreams.extraEnv[0].valueFrom.secretKeyRef.key=AGENTA_ADMIN_KEY",
        ],
        f"workerStreams.extraEnv reads AGENTA_ADMIN_KEY from the Secret {admin_secret}",
        "admin key in extraEnv",
    )
    pgauth_ref = [
        "--set",
        "agentRunner.providers.daytona.apiKeySecretRef.name=secret-lists-test-pgauth",
        "--set",
        "agentRunner.providers.daytona.apiKeySecretRef.key=POSTGRES_PASSWORD",
    ]
    failures += render_must_fail(
        pgauth_ref,
        "secretAccess.keys.agentRunner does not list POSTGRES_PASSWORD",
        "runner Daytona setting on the bundled database's Secret",
    )
    relaxed_pgauth = render(pgauth_ref + ["--set", "secretAccess.enforce=false"])
    for container in workload_containers(relaxed_pgauth).get("runner", []):
        for entry in container.get("env") or []:
            ref = (entry.get("valueFrom") or {}).get("secretKeyRef") or {}
            if ref.get("name") == "secret-lists-test-pgauth":
                failures.append("enforce=false: the runner reads the database Secret")

    # A legacy map entry named like a key the chart writes for another purpose does not widen
    # a list. Probe with every key name templates/secrets.yaml writes.
    written = set(
        re.findall(
            r"^\s+([A-Z][A-Z0-9_]+):",
            (CHART_DIR / "templates" / "secrets.yaml").read_text(),
            re.M,
        )
    )
    failures += render_must_fail(
        ["--set", "secrets.oauth.POSTGRES_PASSWORD=different-password"],
        "inconsistent Secret secret-lists-test-pgauth key POSTGRES_PASSWORD",
        "legacy map changes the bundled database password",
    )
    # The chart refuses these keys in the legacy maps (agenta.validatePrivatePort).
    written -= {
        "AGENTA_ADMIN_KEY",
        "AGENTA_MAINTENANCE_KEY",
        "AGENTA_SECRET_TOKEN_KEY",
    }
    probe_values = dict.fromkeys(sorted(written), "placeholder-for-tests-only")
    probe_values["POSTGRES_PASSWORD"] = yaml.safe_load(VALUES.read_text())["postgres"][
        "password"
    ]
    probe = json.dumps(probe_values)
    # secrets.oauth may stand for sign-in keys only: the web list gains nothing else.
    web_keys = keys_per_workload(render(["--set-json", "secrets.oauth=" + probe])).get(
        "web-mobile", set()
    )
    for key in sorted(web_keys - EXPECTED["web-mobile"]):
        if not IDENTITY_KEY.match(key):
            failures.append(f"a secrets.oauth entry named {key} widened the web list")
    # secrets.llmProviders may stand for model provider keys only: a services list that holds
    # only the map (and the required runner token) gains nothing else.
    llm_only = [
        "--set-json",
        "secrets.llmProviders=" + probe,
        "--set-json",
        'secretAccess.keys.services=["AGENTA_RUNNER_TOKEN", "AGENTA_SERVICES_INTERNAL_KEY", "secrets.llmProviders"]',
    ]
    services_keys = keys_per_workload(render(llm_only)).get("services", set())
    for key in sorted(
        services_keys
        - {"AGENTA_RUNNER_TOKEN", "AGENTA_SERVICES_INTERNAL_KEY"}
        - PROVIDER_KEYS
    ):
        failures.append(
            f"a secrets.llmProviders entry named {key} widened the services list"
        )
    if not services_keys & PROVIDER_KEYS:
        failures.append("secrets.llmProviders no longer stands for model provider keys")

    failures += render_must_fail(
        ["--set", "secrets.oauth.AGENTA_RUNNER_TOKEN=placeholder"]
        + [
            "--set",
            "webMobile.extraEnv[0].name=AGENTA_RUNNER_TOKEN",
            "--set",
            "webMobile.extraEnv[0].valueFrom.secretKeyRef.name=secret-lists-test-agenta",
            "--set",
            "webMobile.extraEnv[0].valueFrom.secretKeyRef.key=AGENTA_RUNNER_TOKEN",
        ],
        "webMobile.extraEnv reads AGENTA_RUNNER_TOKEN",
        "map entry named like a platform key",
    )

    # An install that set its own list before the jobs moved to the maintenance key.
    failures += render_must_fail(
        ["--set-json", 'secretAccess.keys.cron=["AGENTA_AUTH_KEY"]'],
        "secretAccess.keys.cron must list AGENTA_MAINTENANCE_KEY",
        "cron list with the old key only",
    )

    # The schema rejects a misspelled workload name.
    failures += render_must_fail(
        ["--set-json", 'secretAccess.keys.crom=["AGENTA_AUTH_KEY"]'],
        "crom",
        "misspelled workload under secretAccess.keys",
    )

    # The switch for one release: enforce false lets these through, but the lists still apply.
    relaxed = env_from + daytona_ref + ["--set", "secretAccess.enforce=false"]
    result = helm_template(relaxed)
    if result.returncode != 0:
        failures.append(
            f"secretAccess.enforce=false still fails:\n{result.stderr.strip()}"
        )
    else:
        relaxed_docs = [doc for doc in yaml.safe_load_all(result.stdout) if doc]
        relaxed_keys = keys_per_workload(relaxed_docs)
        failures += [
            f"enforce=false: {f}"
            for f in compare_connection_strings(
                connection_strings_per_workload(relaxed_docs), "lists"
            )
        ]
        # web-mobile carries the whole-Secret envFrom. The runner's Daytona setting names
        # AGENTA_CRYPT_KEY, which is not on its list, so the filter leaves it out.
        relaxed_expected = dict(EXPECTED)
        relaxed_expected["runner"] = {"AGENTA_RUNNER_TOKEN"}
        for component in sorted(set(relaxed_expected) - {"web-mobile"}):
            if relaxed_keys.get(component) != relaxed_expected[component]:
                failures.append(
                    f"enforce=false: {component} does not get exactly its list"
                )

        if "WARNING: secretAccess.enforce is false" not in render_notes(relaxed):
            failures.append("enforce=false: the install notes do not warn")

    # A workload without a list fails the render, so a new workload cannot skip the rule.
    failures += render_must_fail(
        ["--set", "secretAccess.keys.cron=null"],
        "secretAccess.keys.cron is missing",
        "workload without a list",
    )
    return failures


def test_organization_composio_key_is_required_when_it_is_on() -> None:
    """An existing Secret without the key must stop the api, not start it with the shared
    project."""
    entries = [
        entry
        for containers in workload_containers(render()).values()
        for container in containers
        for entry in container.get("env") or []
        if entry["name"] == "COMPOSIO_ORG_API_KEY"
    ]
    assert entries
    for entry in entries:
        assert not entry["valueFrom"]["secretKeyRef"].get("optional")


def failure_report(failures: list[str]) -> str:
    return "secret lists do not hold:\n" + "\n".join(f"  - {f}" for f in failures)


def test_secret_lists() -> None:
    """pytest entry point. The failures name environment variable names, never values."""
    failures = collect_failures()
    assert not failures, failure_report(failures)


if __name__ == "__main__":
    test_organization_composio_key_is_required_when_it_is_on()
    _failures = collect_failures()
    if _failures:
        raise SystemExit(failure_report(_failures))
    print("OK: each workload gets exactly the platform Secret keys on its list.")
