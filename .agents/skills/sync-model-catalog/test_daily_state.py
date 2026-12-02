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


def draft(**fields):
    return {
        "date": "2026-12-02",
        "release_branch": "release/v0.132.1",
        "pull_requests": [],
        "changes": {"models_added": 0, "harness_updates": []},
        "owner_items": [],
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
        {"cases": [{"status": "pass"}, {"status": "no_credit"}, {"status": "pass"}]},
    )
    report_path = tmp_path / "draft.json"
    report_path.write_text(
        json.dumps(
            draft(
                pull_requests=[{**CATALOG_PR, "action": "opened"}],
                owner_items=[{"kind": "no_credit", "subject": "OpenAI key"}],
                cases_over_limit=2,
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
    assert report["run_check"] == {"pass": 2, "fail": 0, "no_credit": 1, "not_run": 2}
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


def test_start_removes_the_outputs_of_an_earlier_run_that_day(tmp_path, monkeypatch):
    monkeypatch.setenv("AGENTA_MODEL_SYNC_HOME", str(tmp_path))
    monkeypatch.setattr(daily_state, "remote_release_branches", lambda: [])
    first = daily_state.start()
    old = Path(first["run_dir"]) / "model-runs/results.json"
    daily_state.save_json(old, {"cases": [{"status": "pass"}]})

    daily_state.start()

    assert not old.exists()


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
        "first_defaults": {"gemini": {"before": "gemini/a", "after": "gemini/a"}},
        "details": [
            {"title": "Price changes", "path": "price-changes.md", "count": 50}
        ],
    }

    text = daily_state.render_report(report)

    assert text.index("## Needs your decision") < text.index(
        "## First recommended model"
    )
    assert "held $2 input, upstream $0.2403, OpenRouter $0.253" in text
    assert "- gemini: gemini/a -> gemini/a" in text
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
