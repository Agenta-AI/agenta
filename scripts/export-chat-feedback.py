# /// script
# requires-python = ">=3.11"
# dependencies = ["httpx>=0.27,<1"]
# ///
"""Save the feedback one person gave to agents, with the conversations it is about.

Reads one Agenta project through the public API and changes nothing in it. Use it to keep
feedback as material for test sets and evals before the retention of the plan deletes the
conversations.

It saves:
- every annotation the person wrote (chat thumbs, comments, trace annotations);
- every conversation of the agents named with --agent, with or without an annotation,
  because people also type their feedback as a message;
- every other conversation and trace that an annotation points to.

The key must be a personal API key. A service account key cannot read private chats, so an
export made with one would miss conversations without saying so. The script refuses it.

    export AGENTA_HOST=https://eu.cloud.agenta.ai
    export AGENTA_API_KEY=...
    uv run scripts/export-chat-feedback.py --out ~/feedback/eu

The output holds private conversations. Keep it out of git.

    feedback.jsonl         one row per annotation: values, agent, session, turn, trace
    sessions/<id>.json     the session, its records, and its traces
    traces/<id>.json       a trace an annotation points to outside a saved session
    manifest.json          counts, and what could not be read
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Iterator
from uuid import UUID

import httpx

BUILDER_SLUG = "__ag__builder"
RETRY_STATUS = {502, 503, 504}


class ExportError(Exception):
    pass


class Api:
    def __init__(self, host: str, key: str) -> None:
        self.client = httpx.Client(
            base_url=host.rstrip("/").removesuffix("/api") + "/api",
            # Some deployments sit behind a proxy that refuses default Python user agents.
            headers={
                "Authorization": f"ApiKey {key}",
                "User-Agent": "agenta-feedback-export",
            },
            timeout=120,
        )

    def call(self, method: str, path: str, body: dict | None = None) -> dict:
        for attempt in range(5):
            try:
                response = self.client.request(method, path, json=body)
            except httpx.TransportError as error:
                if attempt == 4:
                    raise ExportError(f"{method} {path}: {error}") from error
            else:
                if response.status_code not in RETRY_STATUS or attempt == 4:
                    break
            time.sleep(2**attempt)
        if response.status_code != 200:
            raise ExportError(
                f"{method} {path}: HTTP {response.status_code}: {response.text[:300]}"
            )
        return response.json()

    def pages(self, path: str, body: dict, items: str, limit: int) -> Iterator[dict]:
        """Every item of a windowed query, once."""
        seen: set[tuple] = set()
        windowing: dict = {"limit": limit}
        while True:
            page = self.call("POST", path, {**body, "windowing": windowing})
            found = page.get(items) or []
            new = 0
            for item in found:
                key = tuple(item.get(k) for k in ("session_id", "trace_id", "span_id"))
                if key not in seen:
                    seen.add(key)
                    new += 1
                    yield item
            following = page.get("windowing")
            if len(found) < limit or not following:
                return
            if not new:
                raise ExportError(f"{path}: a full page brought nothing new")
            windowing = following
            if not windowing.get("next"):
                # Without an id in the cursor, the next page skips the items that share
                # the last item's timestamp. Overlap by one step to read them.
                newest = datetime.fromisoformat(windowing["newest"])
                newest += timedelta(microseconds=1)
                windowing = {**windowing, "newest": newest.isoformat()}

    def spans(self, *conditions: dict) -> Iterator[dict]:
        filtering = {"operator": "and", "conditions": list(conditions)}
        return self.pages("/spans/query", {"filtering": filtering}, "spans", 1000)


def ag(span: dict) -> dict:
    return (span.get("attributes") or {}).get("ag") or {}


def is_condition(field: str, value: Any) -> dict:
    return {"field": field, "operator": "is", "value": value}


def feedback_row(span: dict) -> dict:
    attributes = ag(span)
    references = attributes.get("references") or {}
    annotation = attributes.get("annotation") or {}
    return {
        "annotation_trace_id": span["trace_id"],
        "annotation_span_id": span["span_id"],
        "created_at": span.get("created_at"),
        "evaluator": (references.get("evaluator") or {}).get("slug"),
        "outputs": (attributes.get("data") or {}).get("outputs"),
        "scope": annotation.get("scope"),
        "session_id": span.get("session_id")
        or (attributes.get("session") or {}).get("id"),
        "turn_id": span.get("turn_id") or (attributes.get("turn") or {}).get("id"),
        "agent": references.get("application") or references.get("workflow"),
        "agent_revision": references.get("application_revision")
        or references.get("workflow_revision"),
        "links": [
            {"trace_id": link["trace_id"], "span_id": link["span_id"]}
            for link in span.get("links") or []
        ],
        "annotation": span,
    }


def agent_names(api: Api, agent: str) -> set[str]:
    """The agent's id and slug. A session can hold either one alone."""
    try:
        id_ = str(UUID(agent))
    except ValueError:
        answer = api.call(
            "POST", "/workflows/revisions/retrieve", {"workflow_ref": {"slug": agent}}
        )
        names = {agent, (answer.get("workflow_revision") or {}).get("workflow_id")}
    else:
        answer = api.call("GET", f"/workflows/{id_}")
        names = {id_, (answer.get("workflow") or {}).get("slug")}
    if None in names:
        raise ExportError(f"This project has no agent {agent}")
    return names


def write_json(path: Path, value: Any) -> None:
    path.write_text(json.dumps(value, ensure_ascii=False, indent=1))


def file_id(value: str) -> str:
    # The id comes from the server; keep it from naming a path outside the folder.
    return re.sub(r"[^A-Za-z0-9_-]", "_", value)


def export(api: Api, out: Path, agents: list[str]) -> dict:
    try:
        me = api.call("GET", "/profile")
    except ExportError as error:
        raise ExportError(
            f"The key does not act as a person. Use a personal API key. ({error})"
        ) from error

    problems: list[str] = []

    print("Reading annotations", file=sys.stderr)
    feedback = [
        feedback_row(span)
        for span in api.spans(
            is_condition("trace_type", "annotation"),
            is_condition("created_by_id", me["id"]),
        )
        if not span.get("parent_id")
    ]
    annotated = {row["session_id"] for row in feedback if row["session_id"]}

    print("Reading conversations", file=sys.stderr)
    names = {agent: agent_names(api, agent) for agent in agents}
    sessions_per_agent = dict.fromkeys(agents, 0)
    sessions: dict[str, dict] = {}
    # The API can filter by agent, but it then returns at most 500 sessions and does not
    # say that it left some out. So read every session and choose here.
    for session in api.pages(
        "/sessions/query",
        {"include_ended": True, "include_archived": True},
        "sessions",
        200,
    ):
        references = {
            ref.get(key)
            for ref in session.get("references") or []
            for key in ("id", "slug")
        }
        matched = [agent for agent in agents if names[agent] & references]
        for agent in matched:
            sessions_per_agent[agent] += 1
        if matched or session["session_id"] in annotated:
            sessions[session["session_id"]] = session
    for session_id in sorted(annotated - sessions.keys()):
        problems.append(f"session {session_id}: has feedback but cannot be read")

    (out / "sessions").mkdir()
    (out / "traces").mkdir()
    saved_traces: set[str] = set()
    for number, (session_id, session) in enumerate(sessions.items(), 1):
        print(f"Conversation {number}/{len(sessions)}", file=sys.stderr)
        records = api.call(
            "POST", "/sessions/records/query", {"session_id": session_id}
        )
        spans = [
            span
            for span in api.spans(is_condition("session_id", session_id))
            if span.get("trace_type") != "annotation"
        ]
        if not records.get("records"):
            problems.append(f"session {session_id}: no messages left")
        if records.get("records_incomplete"):
            problems.append(f"session {session_id}: the message log has a gap")
        saved_traces |= {span["trace_id"] for span in spans}
        write_json(
            out / "sessions" / f"{file_id(session_id)}.json",
            {
                "session": session,
                "records": records.get("records") or [],
                "records_incomplete": records.get("records_incomplete", False),
                "spans": spans,
            },
        )

    linked = {link["trace_id"] for row in feedback for link in row["links"]}
    lone_traces = 0
    for trace_id in sorted(linked - saved_traces):
        try:
            trace = api.call("GET", f"/traces/{trace_id}")
        except ExportError as error:
            problems.append(f"trace {trace_id}: {error}")
            continue
        if not trace.get("trace"):
            problems.append(f"trace {trace_id}: has feedback but is gone")
            continue
        lone_traces += 1
        write_json(out / "traces" / f"{file_id(trace_id)}.json", trace["trace"])

    with (out / "feedback.jsonl").open("w") as file:
        for row in sorted(feedback, key=lambda row: row["created_at"] or ""):
            file.write(json.dumps(row, ensure_ascii=False) + "\n")

    manifest = {
        "host": str(api.client.base_url),
        "exported_at": datetime.now(timezone.utc).isoformat(),
        "author_user_id": me["id"],
        "feedback": len(feedback),
        "sessions": len(sessions),
        "sessions_per_agent": sessions_per_agent,
        "traces_outside_sessions": lone_traces,
        "problems": problems,
    }
    write_json(out / "manifest.json", manifest)
    return manifest


def main() -> int:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("--out", type=Path, required=True, help="a new folder")
    parser.add_argument(
        "--agent",
        action="append",
        help=f"agent slug or id, repeatable (default: the builder, {BUILDER_SLUG})",
    )
    args = parser.parse_args()

    host, key = os.environ.get("AGENTA_HOST"), os.environ.get("AGENTA_API_KEY")
    if not host or not key:
        parser.error("set AGENTA_HOST and AGENTA_API_KEY")

    out = args.out.expanduser()
    if out.exists():
        parser.error(f"{out} exists already; name a new folder")
    os.umask(0o077)
    out.mkdir(parents=True)

    try:
        manifest = export(Api(host, key), out, args.agent or [BUILDER_SLUG])
    except ExportError as error:
        print(f"Export stopped, {out} is not complete: {error}", file=sys.stderr)
        return 1
    print(json.dumps(manifest, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
