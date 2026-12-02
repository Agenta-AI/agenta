"""Unit tests for `daily_state.py`.

Run: uv run --with pytest pytest .agents/skills/sync-model-catalog/test_daily_state.py
"""

import json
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


def draft(**fields):
    return {
        "date": "2026-12-02",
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
    assert "| gemini/gemini-4-argon | 1.5.2 | 2 | 4 |" in text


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
