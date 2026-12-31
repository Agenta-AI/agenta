"""Acceptance test for the create-only template load.

POST /agent-templates/load with `create_only: true` creates the agent from the template,
starts no session, and answers the composed first message for the caller to send.

Requires a live stack (AGENTA_API_URL/AGENTA_ADMIN_KEY), see the pytest `acceptance` marker.
"""

import uuid


def _body(**overrides):
    return {
        "source": {"kind": "internal", "key": "pr-reviewer"},
        "base_revision": {
            "uri": "agenta:builtin:agent:v0",
            "parameters": {
                "agent": {
                    "llm": {"model": "openai/gpt-5"},
                    "harness": {"kind": "pi_core"},
                    "runner": {"kind": "sidecar"},
                    "sandbox": {"kind": "local"},
                }
            },
        },
        "initial_message": "Set up the PR reviewer for my repository.",
        "create_only": True,
        **overrides,
    }


def _project_id(authed_api):
    response = authed_api("GET", "/projects")
    assert response.status_code == 200, response.text
    return response.json()[0]["project_id"]


def _load(authed_api, *, key, body):
    return authed_api(
        "POST",
        "/agent-templates/load",
        params={"project_id": _project_id(authed_api)},
        headers={"Idempotency-Key": key},
        json=body,
    )


def _project_sessions(authed_api):
    # The account is new to this class, so any session would be the load's.
    response = authed_api(
        "POST",
        "/sessions/query",
        json={"include_ended": True, "include_archived": True},
    )
    assert response.status_code == 200, response.text
    return response.json().get("sessions", [])


class TestTemplateLoadCreateOnly:
    def test_create_only_creates_the_agent_without_a_session(self, authed_api):
        key = f"create-only-{uuid.uuid4()}"

        created = _load(authed_api, key=key, body=_body())
        assert created.status_code == 201, created.text
        result = created.json()
        assert result["session_id"] is None
        assert result["execution_id"] is None
        assert result["input_id"] is None
        assert result["replayed"] is False
        first_message = result["first_message"]
        assert first_message["display_content"] == (
            "Set up the PR reviewer for my repository."
        )
        assert first_message["content"].startswith(
            "Set up the PR reviewer for my repository.\n\n"
            'Agenta created the agent "PR reviewer" from this template.'
        )
        # GitHub is not connected in a new project, so the setup stays open.
        assert "Template-supplied setup guidance:" in first_message["content"]
        assert "Remaining connection setup:" in first_message["content"]
        assert _project_sessions(authed_api) == []

        replayed = _load(authed_api, key=key, body=_body())
        assert replayed.status_code == 200, replayed.text
        assert replayed.json()["workflow_id"] == result["workflow_id"]
        assert replayed.json()["replayed"] is True
        assert replayed.json()["first_message"] == first_message

        flipped = _load(authed_api, key=key, body=_body(create_only=False))
        assert flipped.status_code == 409, flipped.text
        assert _project_sessions(authed_api) == []
