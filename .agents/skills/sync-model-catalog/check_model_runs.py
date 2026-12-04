# /// script
# requires-python = ">=3.10"
# dependencies = ["httpx>=0.27"]
# ///
"""Check models with real agent runs: one model, one harness, one route per case.

  export AGENTA_BASE=... AGENTA_PROJECT_ID=... AGENTA_API_KEY=...
  uv run check_model_runs.py \\
      --case pi_core,gemini,gemini/gemini-3.8-flash,gateway \\
      --case claude,anthropic,haiku,gateway \\
      --out ./model-runs

`--case` is `harness,provider,model,route[,connection]` and repeats. `connection` is the vault
name of a named connection (a custom provider such as a Bedrock connection); left out, the run
uses the project's default connection for the provider. Each case runs the release gate's `chat`
and `tool` journeys, then reads the run's spans and the model's catalog entry. Output: a table on
stdout, the same table in `<out>/results.md`, and `<out>/results.json`. Exit code 1 when any case
fails.
"""

from __future__ import annotations

import argparse
import concurrent.futures as cf
import datetime as dt
import json
import os
import pathlib
import re
import sys
import time

import httpx

GATE = (
    pathlib.Path(__file__).resolve().parent.parent / "agent-release-gate" / "resources"
)
sys.path.insert(0, str(GATE))

import qa_product  # noqa: E402

REQUIRED_ENV = ("AGENTA_BASE", "AGENTA_PROJECT_ID", "AGENTA_API_KEY")
HARNESSES = ("pi_core", "claude", "codex")
ROUTES = ("direct", "gateway", "builtin", "subscription")
CHECKS = (
    "answered",
    "tool_call",
    "model_matches",
    "run_cost_set",
    "catalog_price_set",
    "catalog_context_window_set",
)
NOT_REPORTED = "not_reported"
NOT_APPLICABLE = "not_applicable"
NO_CREDIT_TEXT = "key has no credit"
# A Bedrock cross-region inference profile names the model with a region prefix; Bedrock reports
# the foundation model id without it.
BEDROCK_PROFILE_PREFIXES = ("us.", "eu.", "apac.", "jp.", "au.", "ca.", "global.")
SUBSCRIPTION_NOT_MOUNTED = "requires a mounted subscription"
SPAN_WAIT_SECONDS = 90.0
NEEDS_SETUP_CODE_RE = re.compile(r'"detail":\s*\{"code":\s*"([a-z_]+)"')
ERROR_TEXT_RE = re.compile(r'"errorText":\s*"((?:[^"\\]|\\.)*)')
# The end of the runner's `ModelNotSettableError` message: the models the harness can set.
VALID_MODELS_RE = re.compile(r"Valid models for this harness: (.*?)\.?\s*$")


class CaseError(ValueError):
    pass


def parse_case(text: str) -> dict:
    parts = [part.strip() for part in text.split(",")]
    if len(parts) not in (4, 5) or not all(parts):
        raise CaseError(
            f"--case {text!r}: expected harness,provider,model,route[,connection]"
        )
    harness, provider, model, route = parts[:4]
    if harness not in HARNESSES:
        raise CaseError(
            f"--case {text!r}: harness must be one of {', '.join(HARNESSES)}"
        )
    if route not in ROUTES:
        raise CaseError(f"--case {text!r}: route must be one of {', '.join(ROUTES)}")
    case = {"harness": harness, "provider": provider, "model": model, "route": route}
    if len(parts) == 5:
        case["connection"] = parts[4]
    return case


def route_misfit(case: dict) -> str | None:
    """Why the case's route cannot carry its harness, or None."""
    if case["route"] == "builtin" and case["harness"] != "pi_core":
        return "the builtin route serves Pi only"
    if case.get("connection") and case["route"] != "gateway":
        return "a named connection runs on the gateway route only"
    return None


def cell_for(case: dict) -> dict:
    """The release gate cell that runs this case."""
    route = case["route"]
    provider = case["provider"]
    if route == "builtin":
        # The built-in models speak the OpenAI chat protocol, as the web app sends them.
        connection = {"mode": "agenta", "slug": "agenta", "namespace": "builtin"}
        provider = "openai"
    elif route == "gateway":
        connection = {"mode": "agenta", "slug": case.get("connection")}
    else:
        # `direct`: the harness reads the key from the runner's environment. `subscription`:
        # the harness uses the login mounted on the runner. Both inject no Agenta credential.
        connection = {"mode": "self_managed", "slug": None}
    return {
        "harness": case["harness"],
        "sandbox": "local",
        "model": case["model"],
        "provider": provider,
        "connection": connection,
    }


def precondition_missing(journeys: list[dict]) -> str | None:
    """The reason a case could not run, when the deployment lacks what its route needs."""
    for journey in journeys:
        turn = journey.get("turn") or {}
        for error in turn.get("errors") or []:
            if SUBSCRIPTION_NOT_MOUNTED in error:
                return "the runner has no mounted subscription login"
        if "agent_needs_setup" in (turn.get("error_codes") or []):
            # The gate keeps the first 500 characters of the body, so read the codes as text.
            codes = NEEDS_SETUP_CODE_RE.findall(" ".join(turn.get("errors") or []))
            return "the route is not set up on this deployment" + (
                f" ({', '.join(codes)})" if codes else ""
            )
    return None


def runner_has_no_key(case: dict, journeys: list[dict]) -> str | None:
    """The reason a `direct` case could not run, when the runner has no key for its provider.

    A `direct` run uses only the keys in the runner's own environment. Without a key for the
    provider, the harness lists no model of it, and the runner refuses the model with its list
    of valid models."""
    if case["route"] != "direct":
        return None
    prefix = f"{case['provider']}/"
    for journey in journeys:
        for text in (journey.get("turn") or {}).get("error_texts") or []:
            match = VALID_MODELS_RE.search(text)
            if match and not any(
                model.strip().startswith(prefix) for model in match.group(1).split(",")
            ):
                return f"runner has no key for {case['provider']}"
    return None


def error_text(turn: dict) -> str:
    """The run's error prose, read from the gate's (cut) error frames, else its reply."""
    errors = turn.get("errors") or []
    texts = [m.group(1) for e in errors for m in [ERROR_TEXT_RE.search(e)] if m]
    return "; ".join(texts or errors) or turn.get("reply") or "no reply"


def credit_exhausted(journeys: list[dict]) -> bool:
    """True when every failed journey failed on a credit refusal, so no other failure hides."""
    from qa_matrix_lib import out_of_credit

    def refused(turn: dict) -> bool:
        # Codex writes the provider's refusal as reply text and sends a generic error frame.
        text = " ".join([*(turn.get("errors") or []), turn.get("reply") or ""])
        return bool(out_of_credit(text, turn.get("error_codes") or []))

    failed = [j.get("turn") or {} for j in journeys if not j.get("pass")]
    return bool(failed) and all(refused(turn) for turn in failed)


def bare_model_id(case: dict) -> str:
    """The upstream id the provider answers with: the case's id without its routing prefix."""
    model = case["model"]
    connection = case.get("connection")
    if connection and model.startswith(f"{connection}/"):
        # `<connection>/<kind>/<upstream id>`: the upstream id may hold slashes of its own.
        return model.split("/", 2)[-1]
    return model.split("/", 1)[1] if "/" in model else model


def expected_answered_model(case: dict, entry: dict | None) -> str | None:
    if case["harness"] == "claude":
        if entry and entry.get("id") == case["model"]:
            return entry.get("resolved_id")
        return case["model"]
    return bare_model_id(case)


def answered_matches(answered: str, expected: str | None) -> bool:
    if expected is None:
        return False
    if answered == expected:
        return True
    return any(
        expected.startswith(prefix) and answered == expected[len(prefix) :]
        for prefix in BEDROCK_PROFILE_PREFIXES
    )


def catalog_entry(catalog: dict, case: dict) -> dict | None:
    """The model's entry in its harness's catalog record."""
    harness = next(
        (h for h in catalog.get("harnesses") or [] if h.get("key") == case["harness"]),
        None,
    )
    entries = ((harness or {}).get("capabilities") or {}).get("model_catalog") or []
    model = case["model"]
    wanted = [model]
    if model.startswith("google/"):
        # The built-in route names a Google model `google/<id>`; the Pi catalog names it
        # `gemini/<id>`.
        wanted.append("gemini/" + model[len("google/") :])
    for wanted_id in wanted:
        for entry in entries:
            if entry.get("id") == wanted_id:
                return entry
    # A concrete Claude id is listed under the alias that runs it.
    return next((e for e in entries if e.get("resolved_id") == model), None)


def chat_spans(spans: list[dict]) -> list[dict]:
    return [s for s in spans if s.get("span_type") == "chat"]


def _attr(span: dict, *path: str):
    value = span.get("attributes") or {}
    for key in path:
        if not isinstance(value, dict):
            return None
        value = value.get(key)
    return value


def observe(spans: list[dict]) -> dict:
    """What the run's model spans say about the model and the cost."""
    chats = chat_spans(spans)
    selected = [_attr(s, "agenta", "model", "selected") for s in chats]
    substituted = [_attr(s, "agenta", "model", "substituted") for s in chats]
    answered = [_attr(s, "gen_ai", "response", "model") for s in chats]
    costs = [_attr(s, "ag", "metrics", "costs", "incremental", "total") for s in chats]
    return {
        "selected_model": next((m for m in selected if m), None),
        "model_substituted": (
            True
            if any(v is True for v in substituted)
            # Every span must say so; one run cannot vouch for another.
            else (
                False if substituted and all(v is False for v in substituted) else None
            )
        ),
        "answered_models": sorted({m for m in answered if m}),
        "cost_usd": round(sum(c for c in costs if isinstance(c, (int, float))), 8),
        "harness_reported_cost": any(
            _attr(s, "gen_ai", "usage", "cost") is not None for s in chats
        ),
        "custom_connection": any(
            _attr(s, "agenta", "model", "custom_connection") is True for s in chats
        ),
        "trace_ids": sorted({s["trace_id"] for s in chats if s.get("trace_id")}),
    }


def judge(
    case: dict, journeys: dict, seen: dict, entry: dict | None
) -> tuple[dict, list[str]]:
    """The six checks and the notes the table shows beside them."""
    notes: list[str] = []
    checks: dict = {
        "answered": bool(journeys["chat"].get("pass")),
        "tool_call": bool(journeys["tool"].get("pass")),
    }

    expected = expected_answered_model(case, entry)
    if not (checks["answered"] or checks["tool_call"]):
        checks["model_matches"] = None
    elif seen.get("sessions_without_spans"):
        checks["model_matches"] = False
        notes.append("no model span arrived for a run")
    elif seen["model_substituted"] is None:
        checks["model_matches"] = False
        notes.append("the runner did not record the selected model")
    elif seen["model_substituted"] is True:
        checks["model_matches"] = False
        notes.append(f"the harness ran {seen['selected_model']} instead")
    elif seen["answered_models"]:
        mismatched = [
            m for m in seen["answered_models"] if not answered_matches(m, expected)
        ]
        checks["model_matches"] = not mismatched
        if mismatched:
            notes.append(f"answered {', '.join(mismatched)}, expected {expected}")
    else:
        checks["model_matches"] = True
        notes.append("answered model not reported")

    if seen["custom_connection"]:
        checks["run_cost_set"] = NOT_REPORTED
        notes.append("custom connection runs are not priced")
    elif seen["cost_usd"] > 0:
        checks["run_cost_set"] = True
    elif seen["harness_reported_cost"]:
        checks["run_cost_set"] = False
    else:
        checks["run_cost_set"] = NOT_REPORTED
        notes.append("harness reports no cost")

    if seen["custom_connection"]:
        checks["catalog_price_set"] = NOT_APPLICABLE
        checks["catalog_context_window_set"] = NOT_APPLICABLE
    elif entry is None:
        checks["catalog_price_set"] = False
        checks["catalog_context_window_set"] = False
        notes.append("no catalog entry")
    else:
        pricing = entry.get("pricing") or {}
        checks["catalog_price_set"] = (pricing.get("input_per_mtok") or 0) > 0 and (
            pricing.get("output_per_mtok") or 0
        ) > 0
        checks["catalog_context_window_set"] = (entry.get("context_window") or 0) > 0
    return checks, notes


def status_of(checks: dict) -> str:
    return "fail" if any(v is False for v in checks.values()) else "pass"


def query_spans(session_id: str) -> list[dict]:
    response = qa_product.api_call(
        "POST",
        "/tracing/spans/query",
        json={
            "focus": "span",
            "filter": {"conditions": [{"field": "session_id", "value": session_id}]},
        },
    )
    response.raise_for_status()
    return response.json().get("spans") or []


def wait_for_chat_spans(
    session_ids: list[str], required: list[str]
) -> tuple[list[dict], list[str]]:
    """The sessions' spans, and the required sessions with no model span yet. Spans land when
    the run ends, and ingestion takes a few seconds. A run that failed before it called the
    model has none, so only the runs that answered are required."""
    deadline = time.monotonic() + SPAN_WAIT_SECONDS
    while True:
        spans = [span for sid in session_ids for span in query_spans(sid)]
        have = {_attr(s, "ag", "session", "id") for s in chat_spans(spans)}
        missing = [sid for sid in required if sid not in have]
        if not missing or time.monotonic() > deadline:
            return spans, missing
        time.sleep(5)


def fetch_catalog() -> dict:
    response = qa_product.api_call("GET", "/workflows/catalog/harnesses/")
    response.raise_for_status()
    return response.json()


def run_case(case: dict, catalog: dict) -> dict:
    started = time.monotonic()
    result = {
        "case": case,
        "status": "not_run",
        "checks": {name: None for name in CHECKS},
        "observed": {},
        "evidence": {"session_ids": [], "trace_ids": []},
        "reason": None,
        "notes": [],
    }

    def done() -> dict:
        result["duration_seconds"] = round(time.monotonic() - started, 1)
        return result

    misfit = route_misfit(case)
    if misfit:
        result["reason"] = misfit
        return done()

    cell = cell_for(case)
    try:
        journeys = {"chat": qa_product.j1_chat(cell), "tool": qa_product.j3_tool(cell)}
    except httpx.HTTPError as error:
        result["status"] = "fail"
        result["reason"] = f"the run request failed: {type(error).__name__}: {error}"
        return done()
    session_ids = [j["session_id"] for j in journeys.values()]
    result["evidence"]["session_ids"] = session_ids

    missing = precondition_missing(list(journeys.values())) or runner_has_no_key(
        case, list(journeys.values())
    )
    if missing:
        result["reason"] = missing
        return done()
    if credit_exhausted(list(journeys.values())):
        result["status"] = "no_credit"
        result["reason"] = NO_CREDIT_TEXT
        return done()

    try:
        spans, missing_spans = wait_for_chat_spans(
            session_ids, [j["session_id"] for j in journeys.values() if j.get("pass")]
        )
    except httpx.HTTPError as error:
        result["status"] = "fail"
        result["reason"] = f"the span query failed: {type(error).__name__}: {error}"
        return done()
    seen = observe(spans)
    seen["sessions_without_spans"] = missing_spans
    entry = catalog_entry(catalog, case)
    checks, notes = judge(case, journeys, seen, entry)
    result["checks"] = checks
    result["notes"] = notes
    result["status"] = status_of(checks)
    if result["status"] == "fail" and not (checks["answered"] and checks["tool_call"]):
        failed = [j for j in journeys.values() if not j.get("pass")]
        result["reason"] = qa_product.sanitize(
            "; ".join(error_text(j["turn"]) for j in failed)
        )
    result["observed"] = {
        "selected_model": seen["selected_model"],
        "model_substituted": seen["model_substituted"],
        "answered_model": ", ".join(seen["answered_models"]) or None,
        "cost_usd": seen["cost_usd"],
        "context_window": (entry or {}).get("context_window"),
    }
    result["evidence"]["trace_ids"] = seen["trace_ids"]
    return done()


def _cell_text(value) -> str:
    if value is True:
        return "yes"
    if value is False:
        return "NO"
    if value is None:
        return "-"
    return str(value).replace("_", " ")


def table(results: list[dict]) -> str:
    header = (
        "| Harness | Model | Route | Status | Answered | Tool call | Model matches "
        "| Run cost | Catalog price | Context window | Notes |"
    )
    lines = [header, "|" + "---|" * 11]
    for r in results:
        case = r["case"]
        route = case["route"] + (
            f" ({case['connection']})" if case.get("connection") else ""
        )
        notes = "; ".join(filter(None, [r["reason"], *r["notes"]]))
        lines.append(
            "| "
            + " | ".join(
                [
                    case["harness"],
                    f"`{case['model']}`",
                    route,
                    r["status"].replace("_", " "),
                    *(_cell_text(r["checks"][name]) for name in CHECKS),
                    notes.replace("|", "/"),
                ]
            )
            + " |"
        )
    return "\n".join(lines) + "\n"


def exit_code(results: list[dict]) -> int:
    return 1 if any(r["status"] == "fail" for r in results) else 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--case", action="append", required=True, type=_case_arg)
    parser.add_argument(
        "--out",
        default=f"model-run-checks/{dt.datetime.now(dt.timezone.utc):%Y%m%dT%H%M%SZ}",
        help="folder for results.md and results.json",
    )
    parser.add_argument("--parallel", type=int, default=4, help="cases run at once")
    args = parser.parse_args(argv)

    missing = [name for name in REQUIRED_ENV if not os.environ.get(name)]
    if missing:
        raise SystemExit(
            f"Missing environment variable: {', '.join(missing)}. No run was sent."
        )
    qa_product.resolve_credentials()

    started_at = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    catalog = fetch_catalog()
    with cf.ThreadPoolExecutor(max_workers=max(1, args.parallel)) as pool:
        results = list(pool.map(lambda case: run_case(case, catalog), args.case))

    out = pathlib.Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    text = table(results)
    (out / "results.md").write_text(text)
    (out / "results.json").write_text(
        json.dumps(
            {"schema_version": 1, "started_at": started_at, "cases": results}, indent=2
        )
        + "\n"
    )
    print(text)
    print(f"Results: {out / 'results.md'} and {out / 'results.json'}")
    return exit_code(results)


def _case_arg(text: str) -> dict:
    try:
        return parse_case(text)
    except CaseError as error:
        raise argparse.ArgumentTypeError(str(error)) from error


if __name__ == "__main__":
    sys.exit(main())
