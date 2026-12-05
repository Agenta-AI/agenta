"""Unit tests for `daily_state.py`.

Run: uv run --with pytest pytest .agents/skills/sync-model-catalog/test_daily_state.py
"""

import json
import subprocess
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent))

import daily_state  # noqa: E402

MISSING_FILES = daily_state.missing_files

CATALOG_PR = {
    "kind": "catalog",
    "number": 9001,
    "url": "https://github.com/Agenta-AI/agenta/pull/9001",
    "branch": "chore/model-catalog-2026-12-02",
    "base": "release/v0.132.1",
}


@pytest.fixture(autouse=True)
def no_env_file(tmp_path, monkeypatch):
    monkeypatch.setattr(daily_state, "ENV_FILE", tmp_path / "absent.env")
    monkeypatch.delenv("AGENTA_MODEL_SYNC_WORKTREE", raising=False)
    monkeypatch.setattr(daily_state, "missing_files", lambda branch: [])


def draft(**fields):
    return {
        "date": "2026-12-02",
        "release_branch": "release/v0.132.1",
        "pull_requests": [],
        "changes": {"models_added": 0, "harness_updates": []},
        "owner_items": [],
        "real_run": {"cases": 0},
        "errors": [],
        **fields,
    }


def test_newest_release_branch_by_version():
    refs = [
        "refs/heads/release/v0.131.4",
        "refs/heads/release/v0.132.1",
        "refs/heads/release/v0.99.9",
        "refs/heads/release/v0.132.1-hotfix",
    ]

    assert daily_state.newest_release(refs) == "release/v0.132.1"
    assert daily_state.newest_release([]) is None


@pytest.mark.parametrize(
    "fields, expected",
    [
        ({}, "no_change"),
        ({"pull_requests": [{**CATALOG_PR, "action": "unchanged"}]}, "no_change"),
        ({"pull_requests": [{**CATALOG_PR, "action": "opened"}]}, "pr_opened"),
        ({"pull_requests": [{**CATALOG_PR, "action": "updated"}]}, "pr_updated"),
        (
            {
                "pull_requests": [{**CATALOG_PR, "action": "opened"}],
                "errors": ["check_rate_card.py: HTTP 503"],
            },
            "error",
        ),
    ],
)
def test_the_outcome_follows_the_pull_requests_and_errors(fields, expected):
    assert daily_state.outcome(draft(**fields)) == expected


def test_a_draft_needs_a_date_and_complete_entries():
    problems = daily_state.check_draft(
        draft(
            date="today",
            pull_requests=[{"kind": "catalog"}],
            owner_items=[{"kind": "no_credit"}],
        )
    )

    assert len(problems) == 3
    assert daily_state.check_draft(draft(real_run=None)) == [
        "real_run.cases is required: the length of the step 7 case list (0 when empty)"
    ]
    assert daily_state.check_draft(
        draft(owner_items=[{"kind": "model_run_failed", "subject": "x failed"}])
    )
    assert daily_state.check_draft(draft(release_branch="main"))
    assert daily_state.check_draft(
        draft(pull_requests=[{"kind": "catalog", "action": "opened"}])
    )
    assert daily_state.check_draft(draft()) == []


def test_a_pull_request_entry_needs_a_number_and_a_branch():
    problems = daily_state.check_draft(
        draft(pull_requests=[{"kind": "catalog", "action": "opened", "branch": "b"}])
    )

    assert len(problems) == 1


def test_an_owner_item_keeps_its_first_date_and_a_resolved_one_leaves():
    previous = [
        {"kind": "no_credit", "subject": "OpenAI key", "first_seen": "2026-12-01"},
        {"kind": "no_credit", "subject": "Together key", "first_seen": "2026-12-01"},
    ]
    today = [
        {"kind": "no_credit", "subject": "OpenAI key"},
        {"kind": "price_check", "subject": "kimi input below cache read"},
    ]

    merged = daily_state.merge_owner_items(
        previous, today, "2026-12-02", keep_unreported=False
    )

    assert merged == [
        {
            "kind": "no_credit",
            "subject": "OpenAI key",
            "first_seen": "2026-12-01",
            "reported_on": "2026-12-02",
        },
        {
            "kind": "price_check",
            "subject": "kimi input below cache read",
            "first_seen": "2026-12-02",
            "reported_on": "2026-12-02",
        },
    ]


def test_a_run_that_stopped_early_keeps_the_items_it_could_not_check():
    previous = [
        {"kind": "no_credit", "subject": "OpenAI key", "first_seen": "2026-12-01"}
    ]

    merged = daily_state.merge_owner_items(
        previous,
        [{"kind": "merge_conflict", "subject": "catalog branch"}],
        "2026-12-02",
        keep_unreported=True,
    )

    assert [item["kind"] for item in merged] == ["merge_conflict", "no_credit"]
    assert merged[1]["first_seen"] == "2026-12-01"


def test_finish_writes_the_report_and_the_state(tmp_path, monkeypatch):
    monkeypatch.setenv("AGENTA_MODEL_SYNC_HOME", str(tmp_path))
    state = daily_state.empty_state()
    state["owner_items"] = [
        {"kind": "no_credit", "subject": "OpenAI key", "first_seen": "2026-12-01"}
    ]
    daily_state.save_json(tmp_path / "state.json", state)
    run_dir = tmp_path / "runs/2026-12-02"
    daily_state.save_json(
        run_dir / "catalog-changes.json",
        {
            "installed_pi_price_differences": [
                {
                    "model": "gemini/gemini-4-argon",
                    "installed_pi_version": "1.5.2",
                    "installed_input_per_mtok": 2,
                    "catalog_input_per_mtok": 4,
                }
            ]
        },
    )
    daily_state.save_json(
        run_dir / "harness.json",
        {"packages": {"pi_coding_agent": {"latest": "1.7.0"}}},
    )
    daily_state.save_json(
        run_dir / "model-runs/results.json",
        {
            "cases": [
                result("pass"),
                result("no_credit"),
                result("pass"),
                *[result("pass", f"m/{n}") for n in range(17)],
            ]
        },
    )
    report_path = tmp_path / "draft.json"
    report_path.write_text(
        json.dumps(
            draft(
                pull_requests=[{**CATALOG_PR, "action": "opened"}],
                owner_items=[{"kind": "no_credit", "subject": "OpenAI key"}],
                real_run={"cases": 22},
            )
        )
    )

    text = daily_state.finish(report_path)

    saved = json.loads((tmp_path / "state.json").read_text())
    assert saved["last_run"] == {
        "date": "2026-12-02",
        "outcome": "pr_opened",
        "report": "runs/2026-12-02/report.md",
    }
    assert saved["pull_requests"]["catalog"] == {
        key: CATALOG_PR[key] for key in ("number", "url", "branch", "base")
    }
    assert saved["pull_requests"]["rate_card"] is None
    assert saved["versions_seen"] == {"pi_coding_agent": "1.7.0"}
    assert saved["owner_items"][0]["first_seen"] == "2026-12-01"
    report = json.loads((run_dir / "report.json").read_text())
    assert report["schema_version"] == 1
    assert report["run_check"] == {"pass": 19, "fail": 0, "no_credit": 1, "not_run": 2}
    assert "2 of 22 cases did not run: daily limit." in text
    assert not any(i["kind"] == "run_check_skipped" for i in saved["owner_items"])
    assert (run_dir / "report.md").read_text() == text
    assert "- OpenAI key (since 2026-12-01)" in text
    assert (
        report["installed_pi_price_differences"][0]["model"] == "gemini/gemini-4-argon"
    )
    assert "Installed Pi prices that differ from the catalog: 1 rows" in text


def test_finish_without_step_outputs_keeps_the_versions_seen(tmp_path, monkeypatch):
    monkeypatch.setenv("AGENTA_MODEL_SYNC_HOME", str(tmp_path))
    state = daily_state.empty_state()
    state["versions_seen"] = {"codex_acp": "2.12.1"}
    daily_state.save_json(tmp_path / "state.json", state)
    (tmp_path / "runs/2026-12-02").mkdir(parents=True)
    report_path = tmp_path / "draft.json"
    report_path.write_text(json.dumps(draft(errors=["no release branch on origin"])))

    daily_state.finish(report_path)

    saved = json.loads((tmp_path / "state.json").read_text())
    assert saved["last_run"]["outcome"] == "error"
    assert saved["versions_seen"] == {"codex_acp": "2.12.1"}


def test_state_round_trip(tmp_path):
    state = daily_state.empty_state()
    state["versions_seen"] = {"codex_acp": "2.12.1"}

    daily_state.save_json(tmp_path / "state.json", state)

    assert daily_state.load_state(tmp_path / "state.json") == state
    assert daily_state.load_state(tmp_path / "absent.json") == daily_state.empty_state()


def test_start_clears_a_merged_pull_request(tmp_path, monkeypatch):
    monkeypatch.setenv("AGENTA_MODEL_SYNC_HOME", str(tmp_path))
    state = daily_state.empty_state()
    state["pull_requests"]["catalog"] = {"number": 9001, "branch": "b", "base": "r"}
    daily_state.save_json(tmp_path / "state.json", state)
    monkeypatch.setattr(daily_state, "gh_pr_state", lambda number: "MERGED")
    monkeypatch.setattr(
        daily_state, "remote_release_branches", lambda: ["refs/heads/release/v0.132.1"]
    )

    started = daily_state.start()

    assert started["release_branch"] == "release/v0.132.1"
    assert started["closed_pull_requests"] == [
        {"kind": "catalog", "number": 9001, "branch": "b", "base": "r"}
    ]
    assert started["state"]["pull_requests"]["catalog"] is None
    assert Path(started["run_dir"]).is_dir()


def test_finish_refuses_a_date_without_a_run_folder(tmp_path, monkeypatch):
    monkeypatch.setenv("AGENTA_MODEL_SYNC_HOME", str(tmp_path))
    report_path = tmp_path / "draft.json"
    report_path.write_text(json.dumps(draft(date="2026-12-03")))

    with pytest.raises(SystemExit, match="date of `start`"):
        daily_state.finish(report_path)


def test_start_empties_the_run_folder_of_an_earlier_run_that_day(tmp_path, monkeypatch):
    monkeypatch.setenv("AGENTA_MODEL_SYNC_HOME", str(tmp_path))
    monkeypatch.setattr(daily_state, "remote_release_branches", lambda: [])
    first = daily_state.start()
    old = [
        Path(first["run_dir"]) / name
        for name in ("model-runs/results.json", "proposal.json", "pr-draft.md")
    ]
    for path in old:
        daily_state.save_json(path, {"cases": []})

    daily_state.start()

    assert not any(path.exists() for path in old)
    assert Path(first["run_dir"]).is_dir()


def test_start_stops_when_the_release_branch_lacks_the_job_files(tmp_path, monkeypatch):
    monkeypatch.setenv("AGENTA_MODEL_SYNC_HOME", str(tmp_path))
    monkeypatch.setattr(
        daily_state, "remote_release_branches", lambda: ["refs/heads/release/v0.132.1"]
    )
    monkeypatch.setattr(
        daily_state,
        "missing_files",
        lambda branch: [".agents/skills/sync-model-catalog/check_model_runs.py"],
    )

    started = daily_state.start()

    assert started["missing_files"] == [
        ".agents/skills/sync-model-catalog/check_model_runs.py"
    ]
    assert started["error"].startswith(
        "origin/release/v0.132.1 does not carry the job's files yet"
    )


def test_missing_files_reads_the_release_branch(tmp_path, monkeypatch):
    origin = tmp_path / "origin"
    git(tmp_path, "init", "-q", "-b", "release/v0.132.1", str(origin))
    present = origin / daily_state.REQUIRED_FILES[0]
    present.parent.mkdir(parents=True)
    present.write_text("x")
    git(origin, "add", ".")
    git(origin, "-c", "user.email=a@b", "-c", "user.name=a", "commit", "-q", "-m", "a")
    work = tmp_path / "work"
    git(tmp_path, "clone", "-q", str(origin), str(work))
    monkeypatch.setattr(daily_state, "REPO_ROOT", work)

    missing = MISSING_FILES("release/v0.132.1")

    assert missing == list(daily_state.REQUIRED_FILES[1:])


def test_start_names_the_models_open_owner_items_keep_out(tmp_path, monkeypatch):
    monkeypatch.setenv("AGENTA_MODEL_SYNC_HOME", str(tmp_path))
    state = daily_state.empty_state()
    state["owner_items"] = [
        {
            "kind": "model_run_failed",
            "subject": "openrouter/a/b failed on pi_core gateway",
            "model": "openrouter/a/b",
            "first_seen": "2026-12-01",
        },
        {"kind": "no_credit", "subject": "openai key", "first_seen": "2026-12-01"},
    ]
    daily_state.save_json(tmp_path / "state.json", state)
    monkeypatch.setattr(daily_state, "remote_release_branches", lambda: [])

    assert daily_state.start()["exclude"] == ["openrouter/a/b"]


def test_start_refuses_an_env_file_that_sets_a_compose_variable(tmp_path, monkeypatch):
    compose = tmp_path / "repo/hosting/docker-compose/oss/docker-compose.dev.yml"
    compose.parent.mkdir(parents=True)
    compose.write_text("environment:\n  AGENTA_API_KEY: ${AGENTA_API_KEY:-}\n")
    env_file = tmp_path / "check.env"
    env_file.write_text("AGENTA_MODEL_CHECK_API_KEY=x\nAGENTA_API_KEY=y\n")
    monkeypatch.setattr(daily_state, "REPO_ROOT", tmp_path / "repo")
    monkeypatch.setattr(daily_state, "ENV_FILE", env_file)
    monkeypatch.setenv("AGENTA_MODEL_SYNC_HOME", str(tmp_path / "home"))

    with pytest.raises(SystemExit, match="AGENTA_API_KEY"):
        daily_state.start()


def git(repo, *args):
    subprocess.run(["git", "-C", str(repo), *args], check=True, capture_output=True)


def test_unpushed_commits_and_edits_are_found(tmp_path):
    origin = tmp_path / "origin"
    git(tmp_path, "init", "-q", "-b", "release/v0.132.1", str(origin))
    git(
        origin,
        "-c",
        "user.email=a@b",
        "-c",
        "user.name=a",
        "commit",
        "-q",
        "--allow-empty",
        "-m",
        "base",
    )
    work = tmp_path / "work"
    git(tmp_path, "clone", "-q", str(origin), str(work))
    git(work, "checkout", "-q", "-b", "chore/model-catalog-2026-12-02")

    assert daily_state.unpushed_work(work, "release/v0.132.1") is None
    git(
        work,
        "-c",
        "user.email=a@b",
        "-c",
        "user.name=a",
        "commit",
        "-q",
        "--allow-empty",
        "-m",
        "change",
    )
    assert "1 commits" in daily_state.unpushed_work(work, "release/v0.132.1")
    assert daily_state.unpushed_work(tmp_path / "absent", "release/v0.132.1") is None


def test_a_dry_run_reports_unpushed_work_and_keeps_the_state(tmp_path, monkeypatch):
    monkeypatch.setenv("AGENTA_MODEL_SYNC_HOME", str(tmp_path))
    (tmp_path / "runs/2026-12-02").mkdir(parents=True)
    monkeypatch.setattr(
        daily_state,
        "unpushed_work",
        lambda worktree, release: f"{worktree.name}: 3 commits",
    )
    report_path = tmp_path / "draft.json"
    report_path.write_text(json.dumps(draft()))

    text = daily_state.finish(report_path, dry_run=True)

    assert "Dry run. Nothing was pushed." in text
    assert "## Not pushed" in text
    assert not (tmp_path / "state.json").exists()


def test_unpushed_work_is_an_error_in_a_real_run(tmp_path, monkeypatch):
    monkeypatch.setenv("AGENTA_MODEL_SYNC_HOME", str(tmp_path))
    (tmp_path / "runs/2026-12-02").mkdir(parents=True)
    monkeypatch.setattr(
        daily_state,
        "unpushed_work",
        lambda worktree, release: (
            "worktree has 3 commits" if worktree.name == "worktree" else None
        ),
    )
    report_path = tmp_path / "draft.json"
    report_path.write_text(json.dumps(draft()))

    daily_state.finish(report_path)

    saved = json.loads((tmp_path / "state.json").read_text())
    assert saved["last_run"]["outcome"] == "error"


def test_the_report_puts_decisions_first_and_long_tables_in_files():
    report = {
        "date": "2026-12-02",
        "outcome": "pr_opened",
        "owner_items": [
            {
                "kind": "held_price",
                "subject": "openrouter/moonshotai/kimi-k3.1-pro: price held",
                "detail": "held $2 input, upstream $0.2403, OpenRouter $0.253",
                "first_seen": "2026-12-02",
            }
        ],
        "recommended": {
            "gemini": recommended(["gemini/a"], ["gemini/a", "gemini/b"]),
            "openai": recommended(["openai/x", "openai/y"], ["openai/y"]),
        },
        "details": [
            {"title": "Price changes", "path": "price-changes.md", "count": 50}
        ],
    }

    text = daily_state.render_report(report)

    decisions = text[: text.index("## Recommended models")]
    assert text.index("## Needs your decision") < text.index("## Recommended models")
    assert "held $2 input, upstream $0.2403, OpenRouter $0.253" in decisions
    assert (
        "- The first model (the default of a new agent) of openai changes: "
        "openai/x -> openai/y" in decisions
    )
    assert "- openai: openai/x leave the recommended list" in decisions
    assert "- gemini: first model gemini/a (same); added: gemini/b." in text
    assert "- Price changes: 50 rows, in price-changes.md" in text


def test_compose_unset_names_only_compose_variables_that_are_set(tmp_path, monkeypatch):
    compose = tmp_path / "hosting/docker-compose/ee/docker-compose.dev.yml"
    compose.parent.mkdir(parents=True)
    compose.write_text("a: ${AGENTA_API_KEY:-}\nb: $POSTGRES_PORT\nc: ${UNSET_ONE}\n")

    assert daily_state.compose_variables(tmp_path) == {
        "AGENTA_API_KEY",
        "POSTGRES_PORT",
        "UNSET_ONE",
    }


def test_compose_unset_keeps_home_and_the_shell_variables():
    compose = {"HOME", "PATH", "USER", "AGENTA_API_KEY", "PI_CODING_AGENT_DIR"}
    environ = {"HOME", "PATH", "USER", "AGENTA_API_KEY", "LANG"}

    assert daily_state.compose_unset_names(compose, environ) == ["AGENTA_API_KEY"]


def test_compose_unset_keeps_home_that_the_real_compose_files_read():
    compose = daily_state.compose_variables(daily_state.REPO_ROOT)

    assert "HOME" in compose
    assert "HOME" not in daily_state.compose_unset_names(compose, {"HOME", "PATH"})


def test_deploy_mode_recreates_the_runner_when_the_branch_leaves_it_alone():
    mode = daily_state.deploy_mode(
        ["sdks/python/agenta/sdk/agents/data/models.json", "services/runner.md"]
    )

    assert mode == {
        "runner": "recreate",
        "runsh_runner": "--recreate runner",
        "disk_gb_needed": 3,
        "runner_files": [],
    }


def test_deploy_mode_rebuilds_the_runner_for_a_catalog_change():
    mode = daily_state.deploy_mode(
        [
            "services/runner/config/pi-models.generated.json",
            "sdks/python/agenta/sdk/agents/data/models.json",
        ]
    )

    assert mode == {
        "runner": "rebuild",
        "runsh_runner": "--rebuild runner",
        "disk_gb_needed": 12,
        "runner_files": ["services/runner/config/pi-models.generated.json"],
    }


def result(status, model="openai/gpt-6-luna"):
    return {
        "case": {
            "harness": "pi_core",
            "provider": model.split("/")[0],
            "model": model,
            "route": "gateway",
        },
        "status": status,
    }


def recommended(before, after, excluded=()):
    return {
        "before": before,
        "after": after,
        "added": [m for m in after if m not in before],
        "removed": [m for m in before if m not in after],
        "excluded": list(excluded),
        "first_before": before[0] if before else None,
        "first_after": after[0] if after else None,
    }


def test_a_skipped_real_run_check_shows_as_not_run(tmp_path, monkeypatch):
    monkeypatch.setenv("AGENTA_MODEL_SYNC_HOME", str(tmp_path))
    (tmp_path / "runs/2026-12-02").mkdir(parents=True)
    report_path = tmp_path / "draft.json"
    report_path.write_text(
        json.dumps(
            draft(
                real_run={
                    "cases": 19,
                    "not_run_reason": "disk (20 GB free, 25 GB needed)",
                }
            )
        )
    )

    text = daily_state.finish(report_path)

    report = json.loads((tmp_path / "runs/2026-12-02/report.json").read_text())
    assert report["run_check"]["not_run"] == 19
    assert "19 of 19 cases did not run: disk (20 GB free, 25 GB needed)." in text
    assert "- the real-run check did not run (since 2026-12-02): 19 of 19" in text
    saved = json.loads((tmp_path / "state.json").read_text())
    assert [i["kind"] for i in saved["owner_items"]] == ["run_check_skipped"]


def test_a_skipped_step_keeps_the_owner_items_it_checks(tmp_path, monkeypatch):
    monkeypatch.setenv("AGENTA_MODEL_SYNC_HOME", str(tmp_path))
    state = daily_state.empty_state()
    state["owner_items"] = [
        {
            "kind": "no_credit",
            "subject": "openrouter key of the test stack has no credit",
            "first_seen": "2026-12-01",
        },
        {
            "kind": "model_run_failed",
            "subject": "openrouter/a/b failed on pi_core gateway",
            "model": "openrouter/a/b",
            "first_seen": "2026-12-01",
        },
        {
            "kind": "unplaced_family",
            "subject": "gemini/gemini-4-krypton has no tier",
            "first_seen": "2026-12-01",
        },
    ]
    daily_state.save_json(tmp_path / "state.json", state)
    run_dir = tmp_path / "runs/2026-12-02"
    daily_state.save_json(run_dir / "proposal.json", {"providers": {}})
    report_path = tmp_path / "draft.json"
    report_path.write_text(json.dumps(draft()))

    daily_state.finish(report_path)

    saved = json.loads((tmp_path / "state.json").read_text())
    assert [i["kind"] for i in saved["owner_items"]] == [
        "no_credit",
        "model_run_failed",
    ]


def test_a_failed_model_stays_out_until_a_real_run_passes_it():
    previous = [
        {
            "kind": "model_run_failed",
            "subject": "openrouter/a/b failed on pi_core gateway",
            "model": "openrouter/a/b",
            "first_seen": "2026-12-01",
        }
    ]

    kept = daily_state.merge_owner_items(
        previous, [], "2026-12-02", keep_unreported=False, passed_models=("x/y",)
    )
    resolved = daily_state.merge_owner_items(
        previous,
        [],
        "2026-12-02",
        keep_unreported=False,
        passed_models=("openrouter/a/b",),
    )

    assert kept == previous
    assert resolved == []
    assert daily_state.excluded_models(kept) == ["openrouter/a/b"]


def test_an_old_owner_item_without_a_model_excludes_nothing():
    old = [{"kind": "price_check", "subject": "a price", "first_seen": "2026-12-01"}]

    assert daily_state.excluded_models(old) == []


def test_the_case_list_follows_the_order_of_daily_md():
    cases = daily_state.build_cases(
        recommended={
            "gemini": recommended(
                ["gemini/gemini-3.7-flash"],
                ["gemini/gemini-3.8-flash", "gemini/gemini-4-carbon"],
            ),
            "openrouter": recommended(
                ["openrouter/x/y", "openrouter/google/gemini-4-carbon"],
                ["openrouter/x/y", "openrouter/a/b"],
                excluded=["openrouter/c/d"],
            ),
        },
        changed=["openrouter/x/y", "gemini/gemini-2-pro"],
        harness_updates=[
            {"harness": "codex", "cases": ["codex,openai,gpt-7-sol,gateway"]}
        ],
        builtin_models=["google/gemini-4-carbon", "google/gemini-3.8-flash"],
    )

    assert cases == [
        "pi_core,gemini,gemini/gemini-3.8-flash,gateway",
        "pi_core,openrouter,openrouter/a/b,gateway",
        "pi_core,gemini,gemini/gemini-4-carbon,gateway",
        "codex,openai,gpt-7-sol,gateway",
        "pi_core,gemini,gemini/gemini-3.8-flash,direct",
        "pi_core,agenta,google/gemini-3.8-flash,builtin",
        "pi_core,gemini,gemini/gemini-4-carbon,direct",
        "pi_core,agenta,google/gemini-4-carbon,builtin",
        "pi_core,openrouter,openrouter/x/y,gateway",
        "pi_core,openrouter,openrouter/c/d,gateway",
    ]


def test_cases_cuts_the_list_at_the_daily_limit(tmp_path, monkeypatch):
    run_dir = tmp_path / "run"
    after = [f"openrouter/v/m{n}" for n in range(23)]
    daily_state.save_json(
        run_dir / "recommended-changes.json",
        {"providers": {"openrouter": recommended(after[:1], after)}},
    )
    monkeypatch.setattr(daily_state, "agenta_models", lambda root: [])

    listed = daily_state.cases(run_dir, [])

    assert listed["count"] == 22
    assert len(listed["cases"]) == daily_state.DAILY_CASE_LIMIT
    assert listed["over_limit"] == [
        "pi_core,openrouter,openrouter/v/m21,gateway",
        "pi_core,openrouter,openrouter/v/m22,gateway",
    ]
