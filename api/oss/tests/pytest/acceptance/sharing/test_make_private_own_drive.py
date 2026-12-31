"""Making a shared agent private takes its own drive along, against a running API.

A new agent gets its own drive as home, with the agent's visibility. A private agent's
home must be a private drive of its owner, so the change to private makes the shared
own drive private in the same step, and sharing the agent again shares it again. When
another agent also uses the drive, the change is refused and nothing changes.
"""

from uuid import uuid4

import pytest

from oss.tests.pytest.acceptance.sharing.support import (
    core_rows,
    mock_parameters,
    new_agent,
    set_agent_visibility,
)

pytestmark = [pytest.mark.acceptance, pytest.mark.integration]


def _own_drive(project_id, agent_id) -> dict:
    rows = core_rows(
        "SELECT m.slug, v.visibility, v.owner_user_id::text AS owner_user_id"
        " FROM mounts m JOIN mount_visibility v"
        " ON v.project_id = m.project_id AND v.mount_id = m.id"
        " WHERE m.project_id = $1::uuid AND m.agent_id = $2 AND m.deleted_at IS NULL",
        str(project_id),
        str(agent_id),
    )
    assert len(rows) == 1, rows
    return rows[0]


def test_making_an_agent_private_makes_its_own_drive_private(sharing_team):
    alice, project_id = sharing_team["alice"], sharing_team["project_id"]
    agent = new_agent(alice, visibility="project")
    assert _own_drive(project_id, agent["id"])["visibility"] == "project"

    response = set_agent_visibility(alice, agent["id"], "private")
    assert response.status_code == 200, response.text
    assert response.json()["sharing"]["policy"]["visibility"] == "private"
    own = _own_drive(project_id, agent["id"])
    assert (own["visibility"], own["owner_user_id"]) == ("private", alice.user_id)

    response = set_agent_visibility(alice, agent["id"], "project")
    assert response.status_code == 200, response.text
    assert response.json()["sharing"]["drives_made_shared"] == [own["slug"]]
    assert _own_drive(project_id, agent["id"])["visibility"] == "project"


def test_an_own_drive_another_agent_uses_keeps_the_agent_shared(sharing_team):
    alice, project_id = sharing_team["alice"], sharing_team["project_id"]
    agent = new_agent(alice, visibility="project")
    slug = _own_drive(project_id, agent["id"])["slug"]
    parameters = mock_parameters()
    parameters["agent"]["drives"] = [{"slug": slug}]
    parameters["agent"]["home_drive"] = None
    other = uuid4().hex[:12]
    response = alice(
        "POST",
        "/simple/workflows/",
        json={
            "workflow": {
                "slug": f"m3-{other}",
                "name": f"m3-{other}",
                "flags": {"is_agent": True},
                "visibility": "project",
                "data": {"uri": "agenta:builtin:agent:v0", "parameters": parameters},
            }
        },
    )
    assert response.status_code == 200, response.text

    response = set_agent_visibility(alice, agent["id"], "private")
    assert response.status_code == 409, response.text
    assert response.json()["detail"]["code"] == "home_drive_not_allowed"
    assert _own_drive(project_id, agent["id"])["visibility"] == "project"
