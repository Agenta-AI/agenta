"""Unit tests for check_model_runs.py. No network: journeys, spans and the catalog are stubs.

Run: uv run --with pytest --with httpx pytest .agents/skills/sync-model-catalog/test_check_model_runs.py
"""

import json
import sys
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
GATE = HERE.parent / "agent-release-gate" / "resources"
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(GATE))

import check_model_runs as cmr  # noqa: E402
from test_out_of_credit_skip import CREDIT_ERRORS, NON_CREDIT_ERRORS  # noqa: E402


@pytest.fixture(autouse=True)
def _deployment_env(monkeypatch):
    # qa_matrix_lib reads these at import.
    monkeypatch.setenv("AGENTA_BASE", "http://localhost:9999")
    monkeypatch.setenv("AGENTA_PROJECT_ID", "proj-1")
    monkeypatch.setenv("AGENTA_API_KEY", "test-key")


CATALOG = {
    "harnesses": [
        {
            "key": "pi_core",
            "capabilities": {
                "model_catalog": [
                    {
                        "id": "gemini/gemini-4-neon",
                        "pricing": {"input_per_mtok": 1.0, "output_per_mtok": 4.0},
                        "context_window": 1048576,
                    },
                    {"id": "gemini/unpriced", "pricing": None, "context_window": None},
                ]
            },
        },
        {
            "key": "claude",
            "capabilities": {
                "model_catalog": [
                    {
                        "id": "fable",
                        "resolved_id": "claude-fable-5-3",
                        "pricing": {"input_per_mtok": 5.0, "output_per_mtok": 25.0},
                        "context_window": 1000000,
                    }
                ]
            },
        },
    ]
}


def chat_span(**attrs) -> dict:
    """A chat span as `POST /tracing/spans/query` returns it."""
    attributes: dict = {"ag": {"session": {"id": "s1"}}}
    if "selected" in attrs or "substituted" in attrs or "custom" in attrs:
        model = attributes.setdefault("agenta", {}).setdefault("model", {})
        if "selected" in attrs:
            model["selected"] = attrs["selected"]
        if "substituted" in attrs:
            model["substituted"] = attrs["substituted"]
        if "custom" in attrs:
            model["custom_connection"] = attrs["custom"]
    gen_ai = attributes.setdefault("gen_ai", {})
    if "answered" in attrs:
        gen_ai["response"] = {"model": attrs["answered"]}
    if "harness_cost" in attrs:
        gen_ai["usage"] = {"cost": attrs["harness_cost"]}
    if "cost" in attrs:
        attributes["ag"]["metrics"] = {
            "costs": {"incremental": {"total": attrs["cost"]}}
        }
    return {"span_type": "chat", "trace_id": "t1", "attributes": attributes}


def passed_journeys() -> dict:
    return {
        "chat": {"pass": True, "session_id": "s1", "turn": {}},
        "tool": {"pass": True, "session_id": "s2", "turn": {}},
    }


def judged(case_text: str, *spans: dict) -> tuple[dict, list[str], str]:
    case = cmr.parse_case(case_text)
    seen = cmr.observe(list(spans))
    checks, notes = cmr.judge(
        case, passed_journeys(), seen, cmr.catalog_entry(CATALOG, case)
    )
    return checks, notes, cmr.status_of(checks)


# --------------------------------------------------------------------------- case parsing


def test_parse_case_reads_four_or_five_fields():
    assert cmr.parse_case("pi_core,gemini,gemini/gemini-4-neon,gateway") == {
        "harness": "pi_core",
        "provider": "gemini",
        "model": "gemini/gemini-4-neon",
        "route": "gateway",
    }
    assert (
        cmr.parse_case("pi_core,anthropic,bedrock-us/bedrock/x,gateway,bedrock-us")[
            "connection"
        ]
        == "bedrock-us"
    )


@pytest.mark.parametrize(
    "text",
    [
        "pi_core,gemini,x",
        "pi,gemini,x,gateway",
        "pi_core,gemini,x,cloud",
        "pi_core,,x,gateway",
    ],
)
def test_parse_case_refuses_a_bad_case(text):
    with pytest.raises(cmr.CaseError):
        cmr.parse_case(text)


def test_a_route_that_does_not_fit_the_harness_is_not_run():
    assert cmr.route_misfit(cmr.parse_case("claude,anthropic,fable,builtin"))
    assert (
        cmr.route_misfit(cmr.parse_case("pi_core,agenta,google/gemini-4-neon,builtin"))
        is None
    )


def test_cell_per_route():
    cell = cmr.cell_for(cmr.parse_case("pi_core,agenta,google/gemini-4-neon,builtin"))
    assert cell["connection"] == {
        "mode": "agenta",
        "slug": "agenta",
        "namespace": "builtin",
    }
    assert cell["provider"] == "openai"
    cell = cmr.cell_for(cmr.parse_case("pi_core,anthropic,b/bedrock/x,gateway,b"))
    assert cell["connection"] == {"mode": "agenta", "slug": "b"}
    for route in ("direct", "subscription"):
        cell = cmr.cell_for(cmr.parse_case(f"claude,anthropic,fable,{route}"))
        assert cell["connection"] == {"mode": "self_managed", "slug": None}


def test_missing_deployment_variable_sends_no_run(monkeypatch):
    monkeypatch.delenv("AGENTA_BASE")
    monkeypatch.setattr(cmr, "fetch_catalog", lambda: pytest.fail("sent a request"))
    with pytest.raises(SystemExit, match="AGENTA_BASE"):
        cmr.main(["--case", "pi_core,gemini,gemini/gemini-4-neon,gateway"])


# --------------------------------------------------------------------------- status per check


def test_all_checks_pass():
    checks, _, status = judged(
        "pi_core,gemini,gemini/gemini-4-neon,gateway",
        chat_span(
            selected="google/gemini-4-neon",
            substituted=False,
            answered="gemini-4-neon",
            harness_cost=0.002,
            cost=0.002,
        ),
    )
    assert all(v is True for v in checks.values())
    assert status == "pass"


def test_a_claude_tier_substitution_fails():
    checks, notes, status = judged(
        "claude,anthropic,claude-fable-5-3,gateway",
        chat_span(selected="fable", substituted=True, harness_cost=0.01, cost=0.01),
    )
    assert checks["model_matches"] is False
    assert status == "fail"
    assert "the harness ran fable instead" in notes


def test_a_claude_alias_without_a_response_model_matches():
    checks, notes, status = judged(
        "claude,anthropic,fable,gateway",
        chat_span(selected="fable", substituted=False, harness_cost=0.01, cost=0.01),
    )
    assert checks["model_matches"] is True
    assert "answered model not reported" in notes
    assert status == "pass"


def test_a_concrete_claude_id_finds_its_alias_entry():
    checks, _, _ = judged(
        "claude,anthropic,claude-fable-5-3,gateway",
        chat_span(selected="fable", substituted=False, cost=0.01),
    )
    assert checks["catalog_price_set"] is True


def test_a_zero_cost_fails_when_the_harness_reports_a_cost():
    checks, _, status = judged(
        "pi_core,gemini,gemini/gemini-4-neon,gateway",
        chat_span(
            substituted=False, answered="gemini-4-neon", harness_cost=0.0, cost=0
        ),
    )
    assert checks["run_cost_set"] is False
    assert status == "fail"


def test_a_harness_that_reports_no_cost_does_not_fail():
    checks, notes, status = judged(
        "pi_core,gemini,gemini/gemini-4-neon,gateway",
        chat_span(substituted=False, answered="gemini-4-neon"),
    )
    assert checks["run_cost_set"] == cmr.NOT_REPORTED
    assert "harness reports no cost" in notes
    assert status == "pass"


def test_a_model_without_catalog_price_fails():
    checks, _, status = judged(
        "pi_core,gemini,gemini/unpriced,gateway",
        chat_span(substituted=False, answered="unpriced", cost=0.1),
    )
    assert checks["catalog_price_set"] is False
    assert checks["catalog_context_window_set"] is False
    assert status == "fail"


def test_a_custom_connection_skips_catalog_and_cost():
    checks, _, status = judged(
        "pi_core,anthropic,bedrock-us/bedrock/us.anthropic.claude-haiku-4-5-v1:0,gateway,bedrock-us",
        chat_span(
            answered="anthropic.claude-haiku-4-5-v1:0",
            substituted=False,
            custom=True,
            harness_cost=0.01,
        ),
    )
    assert checks["model_matches"] is True
    assert checks["run_cost_set"] == cmr.NOT_REPORTED
    assert checks["catalog_price_set"] == cmr.NOT_APPLICABLE
    assert status == "pass"


def test_a_span_without_the_selected_model_fails():
    checks, notes, status = judged(
        "claude,anthropic,fable,gateway", chat_span(harness_cost=0.01, cost=0.01)
    )
    assert checks["model_matches"] is False
    assert "the runner did not record the selected model" in notes
    assert status == "fail"


# --------------------------------------------------------------------------- expected model


@pytest.mark.parametrize(
    "case_text, expected",
    [
        ("pi_core,gemini,gemini/gemini-4-neon,gateway", "gemini-4-neon"),
        (
            "pi_core,openrouter,openrouter/anthropic/claude-haiku-4.5,gateway",
            "anthropic/claude-haiku-4.5",
        ),
        ("codex,openai,gpt-5.6-luna,gateway", "gpt-5.6-luna"),
        ("pi_core,agenta,google/gemini-4-neon,builtin", "gemini-4-neon"),
        ("claude,anthropic,fable,gateway", "claude-fable-5-3"),
        ("claude,anthropic,claude-fable-5-3,gateway", "claude-fable-5-3"),
        (
            "pi_core,anthropic,b/bedrock/us.anthropic.x-v1:0,gateway,b",
            "us.anthropic.x-v1:0",
        ),
        (
            "pi_core,openai,orx/custom/deepseek/deepseek-v4,gateway,orx",
            "deepseek/deepseek-v4",
        ),
        (
            "pi_core,openrouter,openrouter/anthropic/claude-haiku-4.5,gateway,team",
            "anthropic/claude-haiku-4.5",
        ),
    ],
)
def test_expected_answered_model(case_text, expected):
    case = cmr.parse_case(case_text)
    assert (
        cmr.expected_answered_model(case, cmr.catalog_entry(CATALOG, case)) == expected
    )


def test_no_comparison_across_spellings():
    assert cmr.answered_matches("gemini-4-neon", "gemini-4-neon")
    assert not cmr.answered_matches("google/gemini-4-neon", "gemini-4-neon")
    assert not cmr.answered_matches("gemini-4-neon-001", "gemini-4-neon")
    assert cmr.answered_matches("anthropic.x-v1:0", "us.anthropic.x-v1:0")
    assert not cmr.answered_matches("x", None)


# --------------------------------------------------------------------------- credit and setup


def failed(text: str, codes=()) -> list[dict]:
    return [{"pass": False, "turn": {"errors": [text], "error_codes": list(codes)}}]


@pytest.mark.parametrize("text", CREDIT_ERRORS)
def test_a_credit_error_is_no_credit(text):
    assert cmr.credit_exhausted(failed(text))


@pytest.mark.parametrize("text", NON_CREDIT_ERRORS)
def test_any_other_error_is_not_no_credit(text):
    assert not cmr.credit_exhausted(failed(text))


def test_codex_credit_refusal_in_the_reply_is_no_credit():
    journeys = [
        {
            "pass": False,
            "turn": {
                "errors": [
                    '{"type": "error", "errorText": "Internal agent error: Internal error"}'
                ],
                "reply": "Quota exceeded. Check your plan and billing details.",
            },
        }
    ]
    assert cmr.credit_exhausted(journeys)


def test_a_missing_setup_or_login_is_not_run():
    assert "not set up" in cmr.precondition_missing(
        [{"turn": {"errors": ["HTTP 422: {}"], "error_codes": ["agent_needs_setup"]}}]
    )
    assert "subscription" in cmr.precondition_missing(
        failed("runtime_provided local run requires a mounted subscription")
    )
    assert cmr.precondition_missing(failed("agent run failed")) is None


# --------------------------------------------------------------------------- output


def test_results_files_and_exit_code(monkeypatch, tmp_path):
    outcomes = iter(["pass", "pass", "fail"])

    def fake_run(case, catalog):
        return {
            "case": case,
            "status": next(outcomes),
            "checks": {name: True for name in cmr.CHECKS},
            "observed": {},
            "evidence": {"session_ids": [], "trace_ids": []},
            "reason": None,
            "notes": [],
            "duration_seconds": 1.0,
        }

    monkeypatch.setattr(cmr, "fetch_catalog", lambda: CATALOG)
    monkeypatch.setattr(cmr, "run_case", fake_run)
    monkeypatch.setattr(cmr.qa_product, "resolve_credentials", lambda: None)
    code = cmr.main(
        [
            "--parallel",
            "1",
            "--out",
            str(tmp_path),
            "--case",
            "pi_core,gemini,gemini/gemini-4-neon,gateway",
            "--case",
            "claude,anthropic,fable,gateway",
            "--case",
            "codex,openai,gpt-5.6-luna,gateway",
        ]
    )
    assert code == 1
    data = json.loads((tmp_path / "results.json").read_text())
    assert data["schema_version"] == 1
    assert [c["status"] for c in data["cases"]] == ["pass", "pass", "fail"]
    assert set(data["cases"][0]) >= {
        "case",
        "status",
        "checks",
        "observed",
        "evidence",
        "reason",
        "duration_seconds",
    }
    rows = (tmp_path / "results.md").read_text().splitlines()
    assert [row.split(" | ")[3] for row in rows[2:]] == ["pass", "pass", "fail"]


def test_no_credit_and_not_run_do_not_fail_the_exit_code():
    assert (
        cmr.exit_code(
            [{"status": "no_credit"}, {"status": "not_run"}, {"status": "pass"}]
        )
        == 0
    )
    assert cmr.exit_code([{"status": "fail"}]) == 1


# --------------------------------------------------------------------------- run_case


def journey(passed: bool, session_id: str, **turn) -> dict:
    return {"pass": passed, "session_id": session_id, "turn": turn}


def stub_run(monkeypatch, chat: dict, tool: dict, spans=None):
    monkeypatch.setattr(cmr.qa_product, "j1_chat", lambda cell: chat)
    monkeypatch.setattr(cmr.qa_product, "j3_tool", lambda cell: tool)
    monkeypatch.setattr(cmr, "SPAN_WAIT_SECONDS", 0)

    def query(session_id):
        if isinstance(spans, Exception):
            raise spans
        return [
            s
            for s in spans or []
            if s["attributes"]["ag"]["session"]["id"] == session_id
        ]

    monkeypatch.setattr(cmr, "query_spans", query)


def span_for(session_id: str, **attrs) -> dict:
    span = chat_span(**attrs)
    span["attributes"]["ag"]["session"]["id"] = session_id
    return span


CASE = "pi_core,gemini,gemini/gemini-4-neon,gateway"
GOOD = dict(
    selected="google/gemini-4-neon",
    substituted=False,
    answered="gemini-4-neon",
    cost=0.01,
)


def test_run_case_passes_with_spans_from_both_runs(monkeypatch):
    stub_run(
        monkeypatch,
        journey(True, "s1"),
        journey(True, "s2"),
        [span_for("s1", **GOOD), span_for("s2", **GOOD)],
    )
    result = cmr.run_case(cmr.parse_case(CASE), CATALOG)
    assert result["status"] == "pass"
    assert result["evidence"]["session_ids"] == ["s1", "s2"]
    assert result["observed"]["context_window"] == 1048576


def test_run_case_fails_when_a_run_has_no_model_span(monkeypatch):
    stub_run(
        monkeypatch, journey(True, "s1"), journey(True, "s2"), [span_for("s1", **GOOD)]
    )
    result = cmr.run_case(cmr.parse_case(CASE), CATALOG)
    assert result["status"] == "fail"
    assert "no model span arrived for a run" in result["notes"]


def test_run_case_keeps_the_sessions_when_the_span_query_fails(monkeypatch):
    stub_run(
        monkeypatch,
        journey(True, "s1"),
        journey(True, "s2"),
        cmr.httpx.ReadTimeout("slow"),
    )
    result = cmr.run_case(cmr.parse_case(CASE), CATALOG)
    assert result["status"] == "fail"
    assert result["evidence"]["session_ids"] == ["s1", "s2"]
    assert "span query failed" in result["reason"]


def test_run_case_reports_no_credit(monkeypatch):
    stub_run(
        monkeypatch,
        journey(False, "s1", errors=["insufficient_quota"]),
        journey(False, "s2", errors=["insufficient_quota"]),
    )
    result = cmr.run_case(cmr.parse_case(CASE), CATALOG)
    assert (result["status"], result["reason"]) == ("no_credit", cmr.NO_CREDIT_TEXT)


def test_run_case_reports_a_route_that_is_not_set_up(monkeypatch):
    needs_setup = dict(errors=["HTTP 422: {}"], error_codes=["agent_needs_setup"])
    stub_run(
        monkeypatch,
        journey(False, "s1", **needs_setup),
        journey(False, "s2", **needs_setup),
    )
    result = cmr.run_case(
        cmr.parse_case("pi_core,agenta,google/gemini-4-neon,builtin"), CATALOG
    )
    assert result["status"] == "not_run"
    assert "not set up" in result["reason"]


def not_settable(model: str, valid: str) -> dict:
    """The coded error frame of the runner's `ModelNotSettableError`, as the gate keeps it."""
    text = (
        f"Agent run failed: model '{model}' is not available on this run (Session "
        f"'83dcafad-cca2-4ef6-8d29-396b7ea37496:pi_core' does not support value '{model}' "
        f"for category 'model' (configId='model'). Allowed values: {valid}). "
        f"Valid models for this harness: {valid}."
    )
    frame = json.dumps(
        {
            "type": "data-agent-error",
            "data": {"code": "agent_run_failed", "errorText": text},
        }
    )
    return dict(
        errors=[frame[:300]], error_codes=["agent_run_failed"], error_texts=[text]
    )


def test_run_case_reports_a_direct_case_without_a_runner_key_as_not_run(monkeypatch):
    valid = (
        "anthropic/claude-sonnet-5-5, openai/gpt-6.1-terra, openai-codex/gpt-6.1-terra"
    )
    stub_run(
        monkeypatch,
        journey(False, "s1", **not_settable("gemini/gemini-3.8-flash", valid)),
        journey(False, "s2", **not_settable("gemini/gemini-3.8-flash", valid)),
    )
    result = cmr.run_case(
        cmr.parse_case("pi_core,gemini,gemini/gemini-3.8-flash,direct"), CATALOG
    )
    assert (result["status"], result["reason"]) == (
        "not_run",
        "runner has no key for gemini",
    )


def test_a_refused_model_of_a_provider_the_runner_has_is_still_a_failure():
    case = cmr.parse_case("pi_core,gemini,gemini/gemini-9-typo,direct")
    turn = not_settable("gemini/gemini-9-typo", "gemini/gemini-3.8-flash, openai/gpt-6")
    assert cmr.runner_has_no_key(case, [journey(False, "s1", **turn)]) is None


def test_runner_has_no_key_reads_only_the_direct_route():
    case = cmr.parse_case("pi_core,gemini,gemini/gemini-3.8-flash,gateway")
    turn = not_settable("gemini/gemini-3.8-flash", "openai/gpt-6")
    assert cmr.runner_has_no_key(case, [journey(False, "s1", **turn)]) is None


def test_run_case_sends_no_run_for_a_misfit_route(monkeypatch):
    monkeypatch.setattr(
        cmr.qa_product, "j1_chat", lambda cell: pytest.fail("sent a run")
    )
    result = cmr.run_case(cmr.parse_case("claude,anthropic,fable,builtin"), CATALOG)
    assert result["status"] == "not_run"


def test_run_case_reports_the_error_of_a_failed_run(monkeypatch):
    error = (
        '{"type": "data-agent-error", "data": {"code": "agent_run_failed", '
        '"errorText": "Agent run failed: boom"}}'
    )
    stub_run(
        monkeypatch,
        journey(False, "s1", errors=[error]),
        journey(True, "s2"),
        [span_for("s2", **GOOD)],
    )
    result = cmr.run_case(cmr.parse_case(CASE), CATALOG)
    assert result["status"] == "fail"
    assert result["reason"] == "Agent run failed: boom"
    assert "no model span arrived for a run" not in result["notes"]


def test_run_case_waits_for_no_span_when_both_runs_failed(monkeypatch):
    stub_run(
        monkeypatch,
        journey(False, "s1", errors=["x"]),
        journey(False, "s2", errors=["x"]),
    )
    monkeypatch.setattr(cmr, "SPAN_WAIT_SECONDS", 3600)
    result = cmr.run_case(cmr.parse_case(CASE), CATALOG)
    assert result["status"] == "fail"
    assert result["checks"]["model_matches"] is None
    assert result["duration_seconds"] < 60


def test_one_marked_run_does_not_vouch_for_an_unmarked_one():
    checks, _, status = judged(
        "pi_core,gemini,gemini/gemini-4-neon,gateway",
        chat_span(substituted=False, answered="gemini-4-neon", cost=0.01),
        chat_span(answered="gemini-4-neon", cost=0.01),
    )
    assert checks["model_matches"] is False
    assert status == "fail"


def test_a_credit_refusal_does_not_hide_another_failure():
    journeys = [
        {"pass": False, "turn": {"errors": [], "reply": "PANG"}},
        {"pass": False, "turn": {"errors": ["insufficient_quota"]}},
    ]
    assert not cmr.credit_exhausted(journeys)
    journeys[0] = {"pass": True, "turn": {}}
    assert cmr.credit_exhausted(journeys)
