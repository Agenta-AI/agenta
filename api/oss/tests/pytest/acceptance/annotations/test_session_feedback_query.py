"""`POST /sessions/feedback/query`: a person reads their own chat feedback on a session
they can view, with the role `member` (no `VIEW_SPANS`), against a running API.

Lea, Bob and Omar are members of Alice's project. Lea owns a private session and shares
it with Bob; Omar has no access. Lea and Bob each give chat feedback on the same turn;
Lea also scores that turn with another evaluator.
"""

import secrets
from uuid import uuid4

import pytest

from oss.tests.pytest.acceptance.sharing.support import (
    Caller,
    add_member,
    agent_references,
    bearer,
    create_header,
    create_person,
    delete_person,
    exchanged_run_caller,
    first_id,
    grant,
    heartbeat,
    new_agent,
    new_session_id,
    poll,
    project_key,
    same_answer,
)

pytestmark = [pytest.mark.acceptance]

_RUN_SPAN = "aaaaaaaaaaaaaaaa"


@pytest.fixture
def feedback_team(ag_env, admin_api):
    api_url = ag_env["api_url"]
    uid = uuid4().hex[:12]
    password = secrets.token_urlsafe(18)
    emails = {
        label: f"feedback-{label}-{uid}@test.agenta.ai"
        for label in ("alice", "lea", "bob", "omar")
    }
    created = []
    try:
        people = {}
        for label, email in emails.items():
            people[label] = create_person(admin_api, email=email, password=password)
            created.append(email)
        organization_id = first_id(people["alice"]["organizations"])
        project_id = first_id(people["alice"]["projects"])
        for label in ("lea", "bob", "omar"):
            add_member(
                admin_api,
                organization_id=organization_id,
                project_id=project_id,
                user_id=people[label]["user"]["id"],
                role="member",
            )

        def caller(label):
            return Caller(
                api_url=api_url,
                credentials=bearer(api_url, email=emails[label], password=password),
                project_id=project_id,
                user_id=people[label]["user"]["id"],
            )

        alice_id = people["alice"]["user"]["id"]
        yield {
            **{label: caller(label) for label in ("lea", "bob", "omar")},
            "alice_key": Caller(
                api_url=api_url,
                credentials=project_key(
                    admin_api, project_id=project_id, user_id=alice_id
                ),
                project_id=project_id,
                user_id=alice_id,
            ),
        }
    finally:
        for email in reversed(created):
            delete_person(admin_api, email=email)


def _ingest_run(caller, *, trace_id, session_id, turn_id):
    ag = {"session": {"id": session_id}, "turn": {"id": turn_id}}
    response = caller(
        "POST",
        "/tracing/spans/ingest",
        json={
            "spans": [
                {
                    "trace_id": trace_id,
                    "span_id": _RUN_SPAN,
                    "span_name": "run",
                    "start_time": 1700000000,
                    "end_time": 1700000001,
                    "attributes": {
                        "ag": {
                            **ag,
                            "type": {"trace": "invocation", "span": "agent"},
                            "data": {"inputs": {"q": "hi"}, "outputs": "hello"},
                        }
                    },
                }
            ]
        },
    )
    assert response.status_code == 202, response.text


def _annotate(caller, *, run, session_id, turn_id, evaluator_slug, outputs):
    response = caller(
        "POST",
        "/simple/traces/",
        json={
            "trace": {
                "origin": "human",
                "kind": "adhoc",
                "channel": "web",
                "data": {"outputs": outputs},
                "references": {"evaluator": {"slug": evaluator_slug}},
                "scope": "turn",
                "session_id": session_id,
                "turn_id": turn_id,
                "links": {"subject": {"trace_id": run, "span_id": _RUN_SPAN}},
            }
        },
    )
    assert response.status_code in (200, 202), response.text
    return response.json()["trace"]


def _stored(caller, trace_id):
    def spans():
        response = caller(
            "POST",
            "/tracing/spans/query",
            json={
                "focus": "span",
                "filter": {
                    "conditions": [
                        {"field": "trace_id", "operator": "is", "value": trace_id}
                    ]
                },
            },
        )
        assert response.status_code == 200, response.text
        return response.json().get("spans")

    (span,) = poll(spans)
    return span


def _feedback(caller, session_id):
    return caller("POST", "/sessions/feedback/query", json={"session_id": session_id})


def test_members_read_only_their_own_chat_feedback(feedback_team):
    lea, bob, omar = feedback_team["lea"], feedback_team["bob"], feedback_team["omar"]
    alice_key = feedback_team["alice_key"]

    session_id = new_session_id()
    turn_id = str(uuid4())
    response = create_header(lea, session_id, visibility="private")
    assert response.status_code == 200, response.text
    # Only a session that names its agent can be shared: a turn's heartbeat names it.
    agent = new_agent(lea, visibility="project")
    beat = heartbeat(
        exchanged_run_caller(lea),
        session_id=session_id,
        turn_id=turn_id,
        is_running=False,
        references=agent_references(agent),
    )
    assert beat.status_code == 200, beat.text
    grant(lea, session_id, user_id=bob.user_id, role="participant")

    run = uuid4().hex
    _ingest_run(alice_key, trace_id=run, session_id=session_id, turn_id=turn_id)
    _stored(alice_key, run)

    lea_feedback = _annotate(
        lea,
        run=run,
        session_id=session_id,
        turn_id=turn_id,
        evaluator_slug="chat-feedback",
        outputs={"rating": "bad", "comment": "One tool, not three."},
    )
    lea_score = _annotate(
        lea,
        run=run,
        session_id=session_id,
        turn_id=turn_id,
        evaluator_slug=f"quality-rating-{uuid4().hex[:8]}",
        outputs={"approved": False},
    )
    bob_feedback = _annotate(
        bob,
        run=run,
        session_id=session_id,
        turn_id=turn_id,
        evaluator_slug="chat-feedback",
        outputs={"rating": "good", "comment": ""},
    )
    for created in (lea_feedback, lea_score, bob_feedback):
        _stored(alice_key, created["trace_id"])

    # The owner, a member: her chat feedback only, not Bob's and not her other score.
    response = _feedback(lea, session_id)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["count"] == 1
    (item,) = body["annotations"]
    assert item["trace_id"] == lea_feedback["trace_id"]
    assert item["span_id"] == lea_feedback["span_id"]
    assert item["turn_id"] == turn_id
    assert item["data"] == {
        "outputs": {"rating": "bad", "comment": "One tool, not three."}
    }
    assert item["references"]["evaluator"]["slug"] == "chat-feedback"
    assert item["origin"] == "human" and item["channel"] == "web"

    # A member the session is shared with reads only his own.
    response = _feedback(bob, session_id)
    assert response.status_code == 200, response.text
    assert [a["trace_id"] for a in response.json()["annotations"]] == [
        bob_feedback["trace_id"]
    ]

    # A member without access gets the answer of an unknown session.
    unknown_id = new_session_id()
    hidden = _feedback(omar, session_id)
    unknown = _feedback(omar, unknown_id)
    assert hidden.status_code == 200
    assert hidden.json() == {"count": 0, "annotations": []}
    assert same_answer(hidden, unknown, hidden_id=session_id, unknown_id=unknown_id)
