"""Personal API keys and service accounts (`service-identity`), against a running API.

A personal key acts as its user: the user's role, private reads, and ownership of what
it creates. A service key acts as its service account: the account's role, no private
reads, nothing owned. Only a person manages service accounts. In EE the module runs in
an organization with the RBAC entitlement and in one without.
"""

from uuid import uuid4

import pytest

from oss.tests.pytest.acceptance.sharing.support import (
    NOT_FOUND_BODY,
    Caller,
    core_rows,
    create_header,
    fetch_sharing,
    listed_agents,
    listed_sessions,
    new_agent,
    new_session_id,
    readd_member,
    remove_member,
    service_key,
)
from oss.tests.pytest.acceptance.triggers.test_triggers_schedules import (
    _schedule_payload,
)

pytestmark = [
    pytest.mark.acceptance,
    pytest.mark.integration,
    pytest.mark.xdist_group("sharing_service_identity"),
]


def _edit_call(caller):
    """A call that needs an edit permission (`EDIT_WORKFLOWS`)."""

    return caller(
        "POST",
        "/workflows/",
        json={
            "workflow": {
                "slug": f"si-{uuid4().hex[:10]}",
                "name": "service identity",
                "visibility": "project",
            }
        },
    )


def _read_call(caller):
    return caller("POST", "/workflows/query", json={})


def _account_role(cast):
    # The role every plan offers below admin: `member` without the RBAC entitlement.
    return "editor" if cast.rbac else "member"


def _service_account(cast, *, role, manager="dana"):
    caller = service_key(cast.people[manager].bearer, role=role)
    return caller, caller.user_id


# -- personal keys -----------------------------------------------------------------------


def test_personal_key_acts_with_its_users_role(sharing_cast):
    assert _edit_call(sharing_cast.people["alice"].key).status_code == 200
    # Carol is a viewer: her personal key is one too.
    carol_key = sharing_cast.people["carol"].key
    assert _read_call(carol_key).status_code == 200
    assert _edit_call(carol_key).status_code == 403


def test_viewer_creates_a_personal_key(sharing_cast):
    carol = sharing_cast["carol"]

    created = carol("POST", "/keys/")
    assert created.status_code == 200, created.text
    carol_new_key = Caller(
        api_url=carol.api_url,
        credentials=f"ApiKey {created.json()}",
        project_id=carol.project_id,
        user_id=carol.user_id,
    )
    assert _read_call(carol_new_key).status_code == 200
    assert _edit_call(carol_new_key).status_code == 403

    prefix = created.json().split(".", 1)[0]
    assert prefix in {key["prefix"] for key in carol("GET", "/keys/").json()}
    assert carol("DELETE", f"/keys/{prefix}").status_code == 200
    assert _read_call(carol_new_key).status_code in (401, 403)


def test_removed_user_is_refused(sharing_cast):
    bob_key = sharing_cast.people["bob"].key
    assert _read_call(bob_key).status_code == 200
    remove_member(sharing_cast, "bob")
    try:
        assert _read_call(bob_key).status_code == 403
    finally:
        readd_member(sharing_cast, "bob")
    assert _read_call(bob_key).status_code == 200


def test_personal_key_lists_its_users_private_agent(sharing_cast):
    alice = sharing_cast["alice"]
    agent = new_agent(alice)
    assert agent["access"]["visibility"] == "private"

    assert agent["id"] in listed_agents(sharing_cast.alice_key)
    assert agent["id"] not in listed_agents(sharing_cast.people["bob"].key)


def test_personal_key_lists_its_users_private_session(sharing_cast):
    alice = sharing_cast["alice"]
    session_id = new_session_id()
    assert create_header(alice, session_id).status_code == 200

    assert session_id in listed_sessions(sharing_cast.alice_key)


def test_personal_key_does_not_read_someone_elses_private_session(sharing_cast):
    bob = sharing_cast["bob"]
    session_id = new_session_id()
    assert create_header(bob, session_id).status_code == 200

    assert session_id not in listed_sessions(sharing_cast.alice_key)
    assert fetch_sharing(sharing_cast.alice_key, session_id).json() == NOT_FOUND_BODY


def test_schedule_made_with_a_personal_key_runs_as_the_user(sharing_cast):
    alice_key = sharing_cast.alice_key

    response = alice_key("POST", "/triggers/schedules/", json=_schedule_payload())
    assert response.status_code == 200, response.text
    schedule = response.json()["schedule"]
    assert schedule["principal"] == {"kind": "human", "id": alice_key.user_id}
    alice_key("DELETE", f"/triggers/schedules/{schedule['id']}")


def test_organization_route_refuses_every_key(sharing_cast):
    service, _ = _service_account(sharing_cast, role="admin")
    for caller in (sharing_cast.people["owner"].key, service):
        response = caller("GET", "/secrets/", params={"scope": "organization"})
        assert response.status_code == 403, response.text


# -- service keys ------------------------------------------------------------------------


def test_service_key_creates_ownerless_project_items(sharing_cast):
    service, _ = _service_account(sharing_cast, role="admin")

    agent = new_agent(service)

    assert agent["access"]["visibility"] == "project"
    assert agent["access"].get("owner_user_id") is None
    assert agent["id"] in listed_agents(sharing_cast["bob"])
    # It does not read the private agents of the person who made it.
    private = new_agent(sharing_cast["dana"])
    assert private["id"] not in listed_agents(service)


def test_service_key_acts_with_its_accounts_role(sharing_cast):
    dana = sharing_cast["dana"]
    service, account_id = _service_account(
        sharing_cast, role=_account_role(sharing_cast)
    )
    assert _edit_call(service).status_code == 200

    if sharing_cast.rbac:
        response = dana(
            "PUT",
            f"/service-accounts/{account_id}",
            json={"service_account": {"name": "ci", "role": "viewer"}},
        )
        assert response.status_code == 200, response.text
        assert response.json()["service_account"]["role"] == "viewer"
        assert _read_call(service).status_code == 200
        assert _edit_call(service).status_code == 403


def test_service_key_cannot_manage_keys_or_accounts(sharing_cast):
    service, account_id = _service_account(sharing_cast, role="admin")

    assert service("POST", "/keys/").status_code == 403
    assert service("GET", "/keys/").status_code == 403
    assert service("POST", f"/service-accounts/{account_id}/keys/").status_code == 403
    assert service("POST", "/service-accounts/query").status_code == 403
    assert service("GET", "/profile").status_code == 403


def test_service_key_survives_its_creator_leaving(sharing_cast):
    # Dana makes the account and its key, then leaves the organization.
    service = service_key(sharing_cast["dana"], role="admin")
    assert _read_call(service).status_code == 200

    remove_member(sharing_cast, "dana")
    try:
        assert _read_call(service).status_code == 200
        assert _edit_call(service).status_code == 200
    finally:
        readd_member(sharing_cast, "dana")


def test_key_rotation_keeps_the_schedule(sharing_cast):
    dana = sharing_cast["dana"]
    first = service_key(dana, role="admin")
    account_id = first.user_id

    response = first("POST", "/triggers/schedules/", json=_schedule_payload())
    assert response.status_code == 200, response.text
    schedule = response.json()["schedule"]
    assert schedule["principal"] == {"kind": "service_account", "id": account_id}

    second = dana("POST", f"/service-accounts/{account_id}/keys/")
    assert second.status_code == 200, second.text
    assert (
        dana(
            "DELETE", f"/service-accounts/{account_id}/keys/{first.key_id}"
        ).status_code
        == 200
    )
    assert _read_call(first).status_code in (401, 403)

    rotated = Caller(
        api_url=dana.api_url,
        credentials="ApiKey " + second.json()["value"],
        project_id=dana.project_id,
        user_id=account_id,
    )
    fetched = rotated("GET", f"/triggers/schedules/{schedule['id']}")
    assert fetched.status_code == 200, fetched.text
    assert fetched.json()["schedule"]["principal"] == schedule["principal"]
    assert fetched.json()["schedule"]["flags"].get("is_active", True) is not False
    rotated("DELETE", f"/triggers/schedules/{schedule['id']}")


# -- management --------------------------------------------------------------------------


def test_viewer_reads_and_cannot_manage(sharing_cast):
    _, account_id = _service_account(sharing_cast, role="admin")
    carol = sharing_cast["carol"]

    listed = carol("POST", "/service-accounts/query")
    assert listed.status_code == 200, listed.text
    [item] = [a for a in listed.json()["service_accounts"] if a["id"] == account_id]
    assert item["key_count"] == 1
    keys = carol("GET", f"/service-accounts/{account_id}/keys/")
    assert keys.status_code == 200, keys.text
    # A service key's `created_by_id` is its account: a pod of the previous release
    # finds no user for it and refuses the key.
    assert [k["created_by_id"] for k in keys.json()["api_keys"]] == [account_id]
    assert [set(k) & {"value", "hashed_key"} for k in keys.json()["api_keys"]] == [
        set()
    ]
    assert "value" not in listed.text

    assert (
        carol(
            "POST",
            "/service-accounts/",
            json={"service_account": {"name": "x", "role": "admin"}},
        ).status_code
        == 403
    )
    assert carol("POST", f"/service-accounts/{account_id}/keys/").status_code == 403
    assert carol("DELETE", f"/service-accounts/{account_id}").status_code == 403


def test_editor_cannot_create(sharing_cast):
    response = sharing_cast["bob"](
        "POST",
        "/service-accounts/",
        json={"service_account": {"name": "x", "role": "admin"}},
    )
    assert response.status_code == 403


def test_owner_role_is_refused(sharing_cast):
    response = sharing_cast["dana"](
        "POST",
        "/service-accounts/",
        json={"service_account": {"name": "x", "role": "owner"}},
    )
    assert response.status_code == 400, response.text


def test_delete_revokes_every_key(sharing_cast):
    dana = sharing_cast["dana"]
    first = service_key(dana, role="admin")
    account_id = first.user_id
    second = dana("POST", f"/service-accounts/{account_id}/keys/")
    assert second.status_code == 200
    second_caller = Caller(
        api_url=dana.api_url,
        credentials="ApiKey " + second.json()["value"],
        project_id=dana.project_id,
        user_id=account_id,
    )
    assert _read_call(first).status_code == 200
    assert _read_call(second_caller).status_code == 200

    response = dana("DELETE", f"/service-accounts/{account_id}")
    assert response.status_code == 200, response.text

    assert _read_call(first).status_code in (401, 403)
    assert _read_call(second_caller).status_code in (401, 403)
    assert dana("GET", f"/service-accounts/{account_id}").status_code == 404
    assert account_id not in {
        a["id"]
        for a in dana("POST", "/service-accounts/query").json()["service_accounts"]
    }


def test_personal_key_manages_service_accounts(sharing_cast):
    dana_key = sharing_cast.people["dana"].key
    response = dana_key(
        "POST",
        "/service-accounts/",
        json={"service_account": {"name": "by key", "role": "admin"}},
    )
    assert response.status_code == 200, response.text


def test_service_keys_are_not_personal_keys(sharing_cast):
    dana = sharing_cast["dana"]
    service = service_key(dana, role="admin")
    prefixes = {key["prefix"] for key in dana("GET", "/keys/").json()}
    service_prefix = service.credentials.split(" ", 1)[1].split(".", 1)[0]

    assert service_prefix not in prefixes
    assert dana("DELETE", f"/keys/{service_prefix}").status_code == 404


# -- legacy keys -------------------------------------------------------------------------


def test_a_key_made_by_an_old_pod_acts_as_its_creator(sharing_cast):
    """During the rolling deploy an old pod inserts a key without `is_personal`. On a
    new pod it is a legacy key: it acts as its creator, as keys did before, and never
    gets a personal key's private reads or ownership."""

    from oss.src.core.access.api_keys import new_api_key, new_api_key_prefix

    alice = sharing_cast["alice"]
    prefix = new_api_key_prefix()
    hashed_key, value = new_api_key(prefix=prefix)
    [row] = core_rows(
        "INSERT INTO api_keys (id, prefix, hashed_key, project_id, created_by_id, "
        "rate_limit, hidden, created_at, updated_at) "
        "VALUES (gen_random_uuid(), $1, $2, $3::uuid, $4::uuid, 0, false, now(), now()) "
        "RETURNING id, is_personal",
        prefix,
        hashed_key,
        sharing_cast.project_id,
        alice.user_id,
    )
    assert row["is_personal"] is False
    legacy = Caller(
        api_url=alice.api_url,
        credentials=f"ApiKey {value}",
        project_id=alice.project_id,
        user_id=alice.user_id,
    )
    try:
        private = new_agent(alice)
        assert private["id"] not in listed_agents(legacy)

        agent = new_agent(legacy, visibility="private")
        assert agent["access"]["visibility"] == "project"
        assert agent["access"].get("owner_user_id") is None

        assert legacy("POST", "/keys/").status_code == 403
        # Its creator sees it in the key list and can revoke it, as today.
        assert prefix in {key["prefix"] for key in alice("GET", "/keys/").json()}
        assert alice("DELETE", f"/keys/{prefix}").status_code == 200
        assert _read_call(legacy).status_code in (401, 403)
    finally:
        core_rows("DELETE FROM api_keys WHERE id = $1", row["id"])


# -- organization and channel writes -----------------------------------------------------


def test_only_a_person_changes_organization_roles(sharing_cast):
    """Organization writes accept a person: the owner signed in, or the owner's
    personal key (it acts fully as its user). An admin service key and the owner's
    legacy key get 403."""

    owner = sharing_cast.people["owner"]
    dana = sharing_cast.people["dana"]
    # Dana is already admin, a role every plan offers: the write changes nothing.
    body = {
        "email": dana.email,
        "role": dana.role,
        "organization_id": sharing_cast.organization_id,
    }
    route = f"/workspaces/{sharing_cast.organization_id}/roles/"

    service = service_key(owner.bearer, role="admin")
    legacy, legacy_id = _legacy_key(sharing_cast, owner)
    try:
        for caller in (service, legacy):
            response = caller("POST", route, json=body)
            assert response.status_code == 403, response.text
    finally:
        core_rows("DELETE FROM api_keys WHERE id = $1", legacy_id)

    for caller in (owner.key, owner.bearer):
        response = caller("POST", route, json=body)
        assert response.status_code == 200, response.text


def test_only_a_person_sets_up_a_channel(sharing_cast):
    alice = sharing_cast["alice"]
    slug = f"si-{uuid4().hex[:8]}"
    body = {"connection": {"channel": "agenta", "slug": slug, "data": {"bot": slug}}}

    refused = service_key(sharing_cast["dana"])(
        "POST", "/channels/connections/", json=body
    )
    assert refused.status_code == 403, refused.text
    assert refused.json()["detail"] == "A service account cannot set up channels."

    created = sharing_cast.alice_key("POST", "/channels/connections/", json=body)
    assert created.status_code == 200, created.text
    connection_id = created.json()["connection"]["id"]
    agent = new_agent(alice, visibility="project")
    binding = {
        "agent": {
            "connection_id": connection_id,
            "slug": f"si-binding-{uuid4().hex[:8]}",
            "data": {"references": {"workflow_revision": {"id": agent["revision_id"]}}},
        }
    }
    refused = service_key(sharing_cast["dana"])(
        "POST", "/channels/agents/", json=binding
    )
    assert refused.status_code == 403, refused.text
    bound = sharing_cast.alice_key("POST", "/channels/agents/", json=binding)
    assert bound.status_code == 200, bound.text


def test_only_a_person_invites(sharing_cast):
    """An invite adds a person to the organization: an organization write. A service
    key and a legacy key are refused; the owner signed in or with a personal key
    invites."""

    owner = sharing_cast.people["owner"]
    organization_id = sharing_cast.organization_id
    route = f"/organizations/{organization_id}/workspaces/{organization_id}/invite"

    def body():
        # `member` is offered on every plan.
        return [
            {
                "email": f"si-invite-{uuid4().hex[:8]}@test.agenta.ai",
                "roles": ["member"],
            }
        ]

    service = service_key(owner.bearer, role="admin")
    legacy, legacy_id = _legacy_key(sharing_cast, owner)
    try:
        for caller in (service, legacy):
            response = caller("POST", route, json=body())
            assert response.status_code == 403, response.text
            resent = caller("POST", f"{route}/resend", json=body()[0])
            assert resent.status_code == 403, resent.text
    finally:
        core_rows("DELETE FROM api_keys WHERE id = $1", legacy_id)

    # A person invites and resends: signed in, or with a personal key.
    for caller in (owner.key, owner.bearer):
        invite = body()
        response = caller("POST", route, json=invite)
        assert response.status_code == 200, response.text
        resent = caller("POST", f"{route}/resend", json=invite[0])
        assert resent.status_code == 200, resent.text


# -- run credentials exchanged from keys -------------------------------------------------


def _legacy_key(cast, person):
    from oss.src.core.access.api_keys import new_api_key, new_api_key_prefix

    prefix = new_api_key_prefix()
    hashed_key, value = new_api_key(prefix=prefix)
    [row] = core_rows(
        "INSERT INTO api_keys (id, prefix, hashed_key, project_id, created_by_id, "
        "rate_limit, hidden, created_at, updated_at) "
        "VALUES (gen_random_uuid(), $1, $2, $3::uuid, $4::uuid, 0, false, now(), now()) "
        "RETURNING id",
        prefix,
        hashed_key,
        cast.project_id,
        person.user_id,
    )
    caller = Caller(
        api_url=person.bearer.api_url,
        credentials=f"ApiKey {value}",
        project_id=cast.project_id,
        user_id=person.user_id,
    )
    return caller, row["id"]


def _exchanged(caller):
    """The run credential (`Secret`) the exchange mints for this caller."""

    response = caller(
        "GET",
        "/access/permissions/check",
        params={"action": "run_service", "resource_type": "service"},
    )
    assert response.status_code == 200, response.text
    credentials = response.json()["credentials"]
    assert credentials.startswith("Secret ")
    return Caller(
        api_url=caller.api_url,
        credentials=credentials,
        project_id=caller.project_id,
        user_id=caller.user_id,
    )


def test_an_exchanged_key_writes_no_organization_and_sets_up_no_channel(sharing_cast):
    """A key exchanged for a run credential is refused on every organization write
    (role, invite, resend), as the key itself is. A service or legacy key's run
    credential also sets up no channel. The owner signed in still writes."""

    owner = sharing_cast.people["owner"]
    dana = sharing_cast.people["dana"]
    organization_id = sharing_cast.organization_id
    role_route = f"/workspaces/{organization_id}/roles/"
    invite_route = (
        f"/organizations/{organization_id}/workspaces/{organization_id}/invite"
    )
    role_body = {
        "email": dana.email,
        "role": dana.role,
        "organization_id": organization_id,
    }

    def invite_body():
        return [
            {"email": f"si-x-{uuid4().hex[:8]}@test.agenta.ai", "roles": ["member"]}
        ]

    legacy, legacy_id = _legacy_key(sharing_cast, owner)
    try:
        exchanged = {
            "service": _exchanged(service_key(owner.bearer, role="admin")),
            "personal": _exchanged(owner.key),
            "legacy": _exchanged(legacy),
        }
        for label, caller in exchanged.items():
            for method, route, body in (
                ("POST", role_route, role_body),
                ("POST", invite_route, invite_body()),
                ("POST", f"{invite_route}/resend", invite_body()[0]),
            ):
                response = caller(method, route, json=body)
                assert response.status_code == 403, (label, route, response.text)

        slug = f"si-x-{uuid4().hex[:8]}"
        connection = {
            "connection": {"channel": "agenta", "slug": slug, "data": {"bot": slug}}
        }
        for label in ("service", "legacy"):
            refused = exchanged[label](
                "POST", "/channels/connections/", json=connection
            )
            assert refused.status_code == 403, (label, refused.text)
            assert (
                refused.json()["detail"] == "A service account cannot set up channels."
            )
    finally:
        core_rows("DELETE FROM api_keys WHERE id = $1", legacy_id)

    assert owner.bearer("POST", role_route, json=role_body).status_code == 200
    assert owner.bearer("POST", invite_route, json=invite_body()).status_code == 200
