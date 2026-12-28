# /// script
# requires-python = ">=3.11"
# dependencies = ["PyYAML>=6"]
# ///
"""Rendered-chart coverage for serviceAccount.perWorkload.

Off (the default), every workload runs as the one shared ServiceAccount, with
the name and the annotations it always had. On, each workload runs as its own.
The migration Job runs before the regular resources of the release exist, so
its account must be a hook that runs before the Job.

Run: uv run hosting/kubernetes/helm/tests/test_service_accounts.py
Requires the `helm` binary on PATH.
"""

from __future__ import annotations

import subprocess

import yaml

from test_alembic_hook_phase import (
    BASE_ARGS,
    CHART_DIR,
    EXTERNAL_DB,
    PRE,
    PRE_EVENTS,
    annotations,
    hook_events,
    hook_weight,
    migration_job,
    named_resources,
    pod_spec,
)

# The component label of every workload, by its key in serviceAccount.workloads.
WORKLOADS = {
    "agentRunner": "runner",
    "alembic": "alembic",
    "api": "api",
    "cron": "cron",
    "redisDurable": "redis-durable",
    "redisVolatile": "redis-volatile",
    "seaweedfs": "seaweedfs",
    "services": "services",
    "supertokens": "supertokens",
    "webMobile": "web-mobile",
    "workerQueues": "worker-queues",
    "workerStreams": "worker-streams",
}
PER_WORKLOAD = ["--set", "serviceAccount.perWorkload=true"]
# Every optional workload on.
ALL = [
    *EXTERNAL_DB,
    "--set",
    "store.enabled=true,store.accessKey=test,store.secretKey=test-store-secret",
    "--set",
    "agentRunner.enabled=true",
]


def helm(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        ["helm", "template", "agenta", str(CHART_DIR), *BASE_ARGS, *args],
        capture_output=True,
        text=True,
    )


def render(*args: str) -> list[dict]:
    result = helm(*args)
    assert result.returncode == 0, result.stderr
    return [doc for doc in yaml.safe_load_all(result.stdout) if doc]


def accounts_by_component(docs: list[dict]) -> dict[str, str | None]:
    """The ServiceAccount that the pods of each component name."""
    return {
        doc["metadata"]["labels"]["app.kubernetes.io/component"]: pod_spec(doc).get(
            "serviceAccountName"
        )
        for doc in docs
        if doc.get("kind") in ("Deployment", "StatefulSet", "Job")
    }


def test_shared_account_is_the_default() -> None:
    docs = render(
        *ALL, "--set-string", "serviceAccount.annotations.example\\.com/role=shared"
    )
    accounts = named_resources(docs, "ServiceAccount")
    assert set(accounts) == {"agenta"}
    assert annotations(accounts["agenta"]) == {"example.com/role": "shared"}
    assert accounts_by_component(docs) == dict.fromkeys(WORKLOADS.values(), "agenta")


def test_each_workload_gets_its_own_account() -> None:
    for mode in ([], ["--is-upgrade"]):
        for phase in ([], PRE):
            docs = render(*ALL, *PER_WORKLOAD, *phase, *mode)
            used = accounts_by_component(docs)
            assert used == {c: f"agenta-{c}" for c in WORKLOADS.values()}
            accounts = named_resources(docs, "ServiceAccount")
            assert set(accounts) == {"agenta", *used.values()}
            for account in accounts.values():
                assert account["automountServiceAccountToken"] is False


def test_accounts_outlive_a_rollback() -> None:
    # The old pods of the rollout run as the shared account, so it stays. The own
    # accounts stay when a rollback drops them from the release.
    accounts = named_resources(render(*ALL, *PER_WORKLOAD), "ServiceAccount")
    assert hook_events(accounts["agenta"]) == set()
    for component in set(WORKLOADS.values()) - {"alembic"}:
        account = accounts[f"agenta-{component}"]
        assert hook_events(account) == set(), component
        assert annotations(account)["helm.sh/resource-policy"] == "keep", component


def test_migration_account_exists_before_the_job() -> None:
    for phase in ([], PRE):
        docs = render(*ALL, *PER_WORKLOAD, *phase)
        account = named_resources(docs, "ServiceAccount")["agenta-alembic"]
        assert hook_events(account) == PRE_EVENTS
        assert hook_weight(account) < hook_weight(migration_job(docs))
        assert (
            annotations(account)["helm.sh/hook-delete-policy"] == "before-hook-creation"
        )


def test_annotations_reach_one_workload_only() -> None:
    args = [
        *ALL,
        *PER_WORKLOAD,
        "--set-string",
        "serviceAccount.annotations.example\\.com/role=shared",
    ]
    # Set on the shared account and on the api only: no other account may get it.
    api_only = "serviceAccount.workloads.api.annotations.example\\.com/role=api"
    accounts = named_resources(
        render(*args, "--set-string", api_only), "ServiceAccount"
    )
    assert {
        name: annotations(account).get("example.com/role")
        for name, account in accounts.items()
    } == dict.fromkeys(accounts) | {"agenta": "shared", "agenta-api": "api"}

    for key in WORKLOADS:
        args += [
            "--set-string",
            f"serviceAccount.workloads.{key}.annotations.example\\.com/role={key}",
        ]
    accounts = named_resources(render(*args), "ServiceAccount")
    assert annotations(accounts["agenta"]) == {"example.com/role": "shared"}
    for key, component in WORKLOADS.items():
        assert annotations(accounts[f"agenta-{component}"])["example.com/role"] == key


def test_accounts_of_the_operator() -> None:
    own = ["--set", "serviceAccount.create=false", "--set", "serviceAccount.name=own"]
    docs = render(*ALL, *PRE, *own, *PER_WORKLOAD)
    assert named_resources(docs, "ServiceAccount") == {}
    assert accounts_by_component(docs) == {c: f"own-{c}" for c in WORKLOADS.values()}


def test_settings_that_would_be_ignored_are_refused() -> None:
    one = ["--set", "serviceAccount.workloads.api.annotations.role=x"]
    unmanaged = ["--set", "serviceAccount.create=false"]
    named = ["--set", "serviceAccount.name=own"]
    for args, message in (
        (one, "serviceAccount.workloads needs serviceAccount.perWorkload"),
        (
            [*one, *PER_WORKLOAD, *unmanaged, *named],
            "serviceAccount.workloads needs serviceAccount.perWorkload",
        ),
        ([*PER_WORKLOAD, *unmanaged], "needs serviceAccount.name"),
        (
            [
                *PER_WORKLOAD,
                "--set",
                "serviceAccount.workloads.worker-queues.annotations.role=x",
            ],
            "worker-queues",
        ),
    ):
        result = helm(*args)
        assert result.returncode != 0, args
        assert message in result.stderr, result.stderr


if __name__ == "__main__":
    for name, test in list(globals().items()):
        if name.startswith("test_"):
            test()
    print("OK: serviceAccount.perWorkload gives each workload its own account.")
