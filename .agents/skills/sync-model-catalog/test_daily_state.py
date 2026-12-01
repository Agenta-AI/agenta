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
        "outcome": "no_change",
        "pull_requests": [],
        "changes": {key: 0 for key in daily_state.CHANGE_KEYS},
        "run_check": {},
        "installed_pi_price_differences": [],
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
    "fields, problem",
    [
        ({"outcome": "done"}, "outcome must be one of"),
        (
            {"pull_requests": [{**CATALOG_PR, "action": "opened"}]},
            "outcome no_change, but a pull request was opened",
        ),
        ({"outcome": "pr_opened"}, "no pull request has action opened"),
        (
            {
                "outcome": "pr_updated",
                "pull_requests": [{**CATALOG_PR, "action": "unchanged"}],
            },
            "no pull request has action updated",
        ),
        ({"outcome": "error"}, "needs at least one entry in errors"),
        ({"run_check": {"broken": 1}}, "is not a case status"),
    ],
)
def test_report_outcome_must_match_the_report(fields, problem):
    problems = daily_state.check_report(draft(**fields))

    assert any(problem in text for text in problems), problems


@pytest.mark.parametrize(
    "fields",
    [
        {},
        {"outcome": "pr_opened", "pull_requests": [{**CATALOG_PR, "action": "opened"}]},
        {
            "outcome": "pr_updated",
            "pull_requests": [{**CATALOG_PR, "action": "updated"}],
        },
        {"pull_requests": [{**CATALOG_PR, "action": "unchanged"}]},
        {"outcome": "error", "errors": ["merge conflict in assets.py"]},
    ],
)
def test_valid_reports(fields):
    assert daily_state.check_report(draft(**fields)) == []


def test_an_owner_item_keeps_its_first_date_and_a_resolved_one_leaves():
    previous = [
        {"kind": "no_credit", "subject": "OpenAI key", "first_seen": "2026-12-01"},
        {"kind": "no_credit", "subject": "Together key", "first_seen": "2026-12-01"},
    ]
    today = [
        {"kind": "no_credit", "subject": "OpenAI key"},
        {"kind": "price_check", "subject": "kimi input below cache read"},
    ]

    merged = daily_state.merge_owner_items(previous, today, "2026-12-02")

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


def test_finish_writes_the_report_and_the_state(tmp_path, monkeypatch):
    monkeypatch.setenv("AGENTA_MODEL_SYNC_HOME", str(tmp_path))
    state = daily_state.empty_state()
    state["owner_items"] = [
        {"kind": "no_credit", "subject": "OpenAI key", "first_seen": "2026-12-01"}
    ]
    daily_state.save_json(tmp_path / "state.json", state)
    report_path = tmp_path / "draft.json"
    report_path.write_text(
        json.dumps(
            draft(
                outcome="pr_opened",
                pull_requests=[{**CATALOG_PR, "action": "opened"}],
                owner_items=[{"kind": "no_credit", "subject": "OpenAI key"}],
                installed_pi_price_differences=[
                    {
                        "model": "gemini/gemini-4-argon",
                        "installed_pi_version": "1.5.2",
                        "installed_input_per_mtok": 2,
                        "catalog_input_per_mtok": 4,
                    }
                ],
            )
        )
    )
    harness_path = tmp_path / "harness.json"
    harness_path.write_text(
        json.dumps({"packages": {"pi_coding_agent": {"latest": "1.7.0"}}})
    )

    text = daily_state.finish(report_path, harness_path)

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
    report = json.loads((tmp_path / "runs/2026-12-02/report.json").read_text())
    assert report["schema_version"] == 1
    assert (tmp_path / "runs/2026-12-02/report.md").read_text() == text
    assert "- OpenAI key (since 2026-12-01)" in text
    assert "| gemini/gemini-4-argon | 1.5.2 | 2 | 4 |" in text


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
