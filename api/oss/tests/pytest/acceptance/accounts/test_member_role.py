"""The `member` role, route by route (small team roles).

A member uses the product but reads no trace content: spans, traces, analytics,
invocations and annotations by trace id, and evaluations answer 403. Billing changes
answer 403 too. A member keeps what a run needs: chat sessions and turns, OTLP ingest,
and the credit balance. An admin keeps trace reads.

On EE the owner's organization is pinned to Pro, a plan without the RBAC entitlement,
which proves that roles apply there. On OSS the same checks run without a plan.
"""

from urllib.parse import parse_qs, urlparse
from uuid import uuid4

import pytest

from oss.tests.pytest.utils.plans import project_limit, skip_if_plan_offers
from oss.tests.pytest.utils.membership_accounts import (
    add_project_member,
    create_project,
)

_OWNER_PLAN = "cloud_v0_pro"
# Any trace id: the role check answers before the trace is looked up.
_TRACE_ID = "0" * 31 + "1"


def _create_account(admin_api, *, email, plan=None):
    account = {
        "user": {"email": email},
        "options": {
            "create_api_keys": True,
            "return_api_keys": True,
            "seed_defaults": True,
        },
    }
    if plan is not None:
        account["subscription"] = {"plan": plan}
    resp = admin_api(
        "POST", "/admin/simple/accounts/", json={"accounts": {"u": account}}
    )
    assert resp.status_code == 200, resp.text
    return resp.json()["accounts"]["u"]


def _delete_account_by_email(admin_api, *, email):
    resp = admin_api(
        "DELETE",
        "/admin/simple/accounts/",
        json={"accounts": {"u": {"user": {"email": email}}}, "confirm": "delete"},
    )
    assert resp.status_code == 204, resp.text


def _first_id(values):
    return next(iter(values.values()))["id"]


def _add_member(admin_api, *, organization_id, project_id, user_id, role):
    for path, ref in (
        ("organizations", {"organization_ref": {"id": organization_id}}),
        ("projects", {"project_ref": {"id": project_id}}),
    ):
        resp = admin_api(
            "POST",
            f"/admin/simple/accounts/{path}/memberships/",
            json={"membership": {**ref, "user_ref": {"id": user_id}, "role": role}},
        )
        assert resp.status_code == 200, resp.text


def _project_key(admin_api, *, project_id, user_id):
    resp = admin_api(
        "POST",
        "/admin/simple/accounts/api-keys/",
        json={
            "options": {"return_api_keys": True},
            "api_key": {"project_ref": {"id": project_id}, "user_ref": {"id": user_id}},
        },
    )
    assert resp.status_code == 200, resp.text
    account = resp.json()["accounts"][0]
    return next(iter(account["api_keys"].values()))["value"]


@pytest.fixture(scope="module")
def team(admin_api):
    """An owner's organization with one `member`, one `admin` and one `viewer` (a role
    the plan no longer offers), each with a key in the owner's project."""
    uid = uuid4().hex[:12]
    emails = {
        label: f"member-role-{label}-{uid}@test.agenta.ai"
        for label in ("owner", "member", "admin", "viewer")
    }
    owner = _create_account(admin_api, email=emails["owner"], plan=_OWNER_PLAN)
    organization_id = _first_id(owner["organizations"])
    project_id = _first_id(owner["projects"])
    headers = {}
    user_ids = {}
    try:
        for label in ("member", "admin", "viewer"):
            account = _create_account(admin_api, email=emails[label])
            user_ids[label] = account["user"]["id"]
            _add_member(
                admin_api,
                organization_id=organization_id,
                project_id=project_id,
                user_id=account["user"]["id"],
                role=label,
            )
            key = _project_key(
                admin_api, project_id=project_id, user_id=account["user"]["id"]
            )
            headers[label] = {"Authorization": f"ApiKey {key}"}
        yield {
            "organization_id": organization_id,
            "workspace_id": _first_id(owner["workspaces"]),
            "project_id": project_id,
            "headers": headers,
            "user_ids": user_ids,
            "emails": emails,
            "owner_headers": {"Authorization": f"ApiKey {owner['api_keys']['key']}"},
        }
    finally:
        for email in emails.values():
            _delete_account_by_email(admin_api, email=email)


_DENIED_ROUTES = [
    ("POST", "/spans/query", {}),
    ("GET", f"/spans/?trace_id={_TRACE_ID}", None),
    ("POST", "/traces/query", {}),
    ("GET", f"/traces/{_TRACE_ID}", None),
    ("POST", "/spans/analytics/query", {}),
    ("POST", "/tracing/spans/query", {}),
    ("GET", f"/simple/traces/{_TRACE_ID}", None),
    ("GET", f"/invocations/{_TRACE_ID}", None),
    ("GET", f"/annotations/{_TRACE_ID}", None),
    ("POST", "/evaluations/runs/query", {}),
]

_EE_DENIED_ROUTES = [
    ("POST", "/billing/stripe/portals/", None),
    ("POST", "/wallets/usage/query", {}),
]


def _call(admin_api, team, label, method, path, body, **kwargs):
    resp = admin_api(
        method,
        path,
        params={"project_id": team["project_id"]},
        headers=team["headers"][label],
        **({"json": body} if body is not None else {}),
        **kwargs,
    )
    # The wallet routes exist only while `AGENTA_WALLETS_ENABLED` is on.
    if path.startswith("/wallets/") and resp.status_code == 404:
        pytest.skip("wallets are off on this deployment")
    return resp


@pytest.mark.parametrize("method, path, body", _DENIED_ROUTES)
def test_member_cannot_read_trace_content(admin_api, team, method, path, body):
    resp = _call(admin_api, team, "member", method, path, body)
    assert resp.status_code == 403, (path, resp.status_code, resp.text)


@pytest.mark.parametrize("method, path, body", _DENIED_ROUTES)
def test_admin_reads_trace_content(admin_api, team, method, path, body):
    # Reads of a trace that does not exist answer 200 with nothing in it.
    resp = _call(admin_api, team, "admin", method, path, body)
    assert resp.status_code == 200, (path, resp.status_code, resp.text)


@pytest.mark.parametrize("method, path, body", _EE_DENIED_ROUTES)
def test_member_cannot_change_billing(admin_api, team, method, path, body):
    # These 403 answers carry a gzip header over a plain body, so the body is not read.
    resp = _call(admin_api, team, "member", method, path, body, stream=True)
    resp.close()
    assert resp.status_code == 403, (path, resp.status_code)


def test_admin_reads_credit_usage(admin_api, team):
    resp = _call(admin_api, team, "admin", "POST", "/wallets/usage/query", {})
    assert resp.status_code == 200, resp.text


@pytest.mark.parametrize(
    "method, path, body",
    [
        ("POST", "/sessions/streams/query", {}),
        ("POST", "/sessions/turns/query", {}),
        ("POST", "/sessions/records/query", {"session_id": str(uuid4())}),
        ("POST", "/workflows/query", {}),
    ]
    + [("GET", "/wallets/summary", None)],
)
def test_member_keeps_what_a_run_needs(admin_api, team, method, path, body):
    resp = _call(admin_api, team, "member", method, path, body)
    assert resp.status_code == 200, (path, resp.status_code, resp.text)


def test_member_may_ingest_spans(admin_api, team):
    # An empty OTLP export: the permission check passes (`EDIT_SPANS`), and the body
    # holds no span.
    resp = admin_api(
        "POST",
        "/otlp/v1/traces",
        params={"project_id": team["project_id"]},
        headers={
            **team["headers"]["member"],
            "Content-Type": "application/x-protobuf",
        },
        data=b"",
    )
    assert resp.status_code == 200, resp.text


def test_member_cannot_invite_or_change_roles(admin_api, team):
    invite = admin_api(
        "POST",
        f"/organizations/{team['organization_id']}/workspaces/{team['workspace_id']}/invite",
        params={"project_id": team["project_id"]},
        headers=team["headers"]["member"],
        json=[{"email": f"x-{uuid4().hex[:8]}@agenta.ai"}],
    )
    assert invite.status_code == 403, invite.text

    change = admin_api(
        "POST",
        f"/workspaces/{team['workspace_id']}/roles/",
        params={"project_id": team["project_id"]},
        headers=team["headers"]["member"],
        json={
            "email": team["emails"]["viewer"],
            "role": "admin",
            "organization_id": team["organization_id"],
        },
    )
    assert change.status_code == 403, change.text


def test_roles_offered_without_rbac(admin_api, team):
    skip_if_plan_offers(admin_api, plan=_OWNER_PLAN, flag="rbac")
    resp = admin_api(
        "GET",
        "/access/roles",
        params={"project_id": team["project_id"]},
        headers=team["owner_headers"],
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["offered"] == {"roles": ["admin", "member"], "floor_role": "member"}
    # The catalog keeps every role, so stored roles keep a description.
    assert {"viewer", "member", "developer"} <= {r["role"] for r in body["project"]}

    roles = admin_api(
        "GET",
        "/workspaces/roles/",
        params={"project_id": team["project_id"]},
        headers=team["owner_headers"],
    )
    assert roles.status_code == 200, roles.text
    assert [r["role_name"] for r in roles.json()] == ["admin", "member"]


def test_invite_takes_the_floor_role_and_refuses_owner(admin_api, team):
    skip_if_plan_offers(admin_api, plan=_OWNER_PLAN, flag="rbac")
    invite = f"/organizations/{team['organization_id']}/workspaces/{team['workspace_id']}/invite"
    for roles in (["owner"], ["viewer"]):
        refused = admin_api(
            "POST",
            invite,
            params={"project_id": team["project_id"]},
            headers=team["owner_headers"],
            json=[{"email": f"x-{uuid4().hex[:8]}@agenta.ai", "roles": roles}],
        )
        assert refused.status_code == 400, (roles, refused.text)

    # No role: the invitation gets the floor role `member`, which the accepted
    # membership shows.
    email = f"member-role-invitee-{uuid4().hex[:10]}@test.agenta.ai"
    invitee = _create_account(admin_api, email=email)
    try:
        invited = admin_api(
            "POST",
            invite,
            params={"project_id": team["project_id"]},
            headers=team["owner_headers"],
            json=[{"email": email}],
        )
        assert invited.status_code == 200, invited.text
        # With an email provider the API sends the link by email and answers
        # `true`; only without one does the answer carry the link.
        if not isinstance(invited.json(), dict):
            pytest.skip("this deployment sends the invitation link by email")
        token = parse_qs(urlparse(invited.json()["url"]).query)["token"][0]
        accepted = admin_api(
            "POST",
            f"{invite}/accept",
            params={"project_id": team["project_id"]},
            headers={"Authorization": f"ApiKey {invitee['api_keys']['key']}"},
            json={"token": token, "email": email},
        )
        assert accepted.status_code == 200, accepted.text
        key = _project_key(
            admin_api, project_id=team["project_id"], user_id=invitee["user"]["id"]
        )
        projects = admin_api(
            "GET", "/projects/", headers={"Authorization": f"ApiKey {key}"}
        )
        assert projects.status_code == 200, projects.text
        roles = [
            p["user_role"]
            for p in projects.json()
            if p["project_id"] == team["project_id"]
        ]
        assert roles == ["member"]
    finally:
        _delete_account_by_email(admin_api, email=email)


def test_admin_cannot_delete_a_project(admin_api, team):
    resp = admin_api(
        "DELETE",
        f"/projects/{team['project_id']}",
        params={"project_id": team["project_id"]},
        headers=team["headers"]["admin"],
    )
    assert resp.status_code == 403, resp.text


def test_member_creates_and_renames_a_project_but_cannot_delete_or_make_default(
    admin_api, team
):
    # The member passes the permission check; a stack without a license key then refuses
    # a second project, so the project to rename comes from the platform admin route.
    created = admin_api(
        "POST",
        "/projects/",
        params={"project_id": team["project_id"]},
        headers=team["headers"]["member"],
        json={"name": f"member-{uuid4().hex[:8]}"},
    )
    if project_limit(admin_api, plan=_OWNER_PLAN) == 1:
        assert created.status_code == 403, created.text
        assert created.json()["detail"]["code"] == "project_limit_reached"
    else:
        assert created.status_code == 201, created.text
    new_id = create_project(
        admin_api, organization_id=team["organization_id"], name="member"
    )
    add_project_member(
        admin_api, project_id=new_id, user_id=team["user_ids"]["member"], role="member"
    )

    # A key belongs to one project, so the member gets a key for the new project. The
    # accounts, with their projects, go when the fixture ends.
    key = _project_key(admin_api, project_id=new_id, user_id=team["user_ids"]["member"])
    headers = {"Authorization": f"ApiKey {key}"}

    renamed = admin_api(
        "PATCH",
        f"/projects/{new_id}",
        params={"project_id": new_id},
        headers=headers,
        json={"name": f"renamed-{uuid4().hex[:8]}"},
    )
    assert renamed.status_code == 200, renamed.text

    deleted = admin_api(
        "DELETE",
        f"/projects/{new_id}",
        params={"project_id": new_id},
        headers=headers,
    )
    assert deleted.status_code == 403, deleted.text

    # The default project carries organization writes: only owners and admins choose it.
    made_default = admin_api(
        "PATCH",
        f"/projects/{new_id}",
        params={"project_id": new_id},
        headers=headers,
        json={"make_default": True},
    )
    assert made_default.status_code == 403, made_default.text
    created_default = admin_api(
        "POST",
        "/projects/",
        params={"project_id": team["project_id"]},
        headers=team["headers"]["member"],
        json={"name": f"member-{uuid4().hex[:8]}", "make_default": True},
    )
    assert created_default.status_code == 403, created_default.text
    # The admin check runs before the project limit: this is the role's refusal.
    assert isinstance(created_default.json()["detail"], str), created_default.text


def test_a_stored_viewer_keeps_viewer_permissions(admin_api, team):
    # A role the plan does not offer keeps its catalog permissions: reads, no writes.
    reads = _call(admin_api, team, "viewer", "POST", "/spans/query", {})
    assert reads.status_code == 200, reads.text
    writes = _call(
        admin_api,
        team,
        "viewer",
        "POST",
        "/simple/workflows/",
        {"workflow": {"slug": f"v-{uuid4().hex[:8]}", "name": "v"}},
    )
    assert writes.status_code == 403, writes.text
