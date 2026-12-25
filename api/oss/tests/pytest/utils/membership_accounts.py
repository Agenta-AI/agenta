"""Accounts and memberships for the membership acceptance tests, through the admin API.

Members get an organization row and a project row with the same role, so a test checks
the role and not `not_member`. In EE the owner's organization is pinned to a plan with
the RBAC entitlement, so role checks apply.
"""

from uuid import uuid4

from oss.tests.pytest.utils.sessions import session_headers


RBAC_PLAN = "cloud_v0_business"

PERMISSION_DENIED = (
    "You do not have permission to perform this action. "
    "Please contact your Organization Owner"
)


def unique_email(label: str) -> str:
    return f"m1-{label}-{uuid4().hex[:12]}@test.agenta.ai"


def create_account(admin_api, *, email: str) -> dict:
    account = {
        "user": {"email": email},
        "options": {
            "create_api_keys": True,
            "return_api_keys": True,
            "seed_defaults": True,
        },
    }
    account["subscription"] = {"plan": RBAC_PLAN}
    resp = admin_api(
        "POST", "/admin/simple/accounts/", json={"accounts": {"u": account}}
    )
    assert resp.status_code == 200, resp.text
    return resp.json()["accounts"]["u"]


def delete_account(admin_api, *, email: str) -> None:
    resp = admin_api(
        "DELETE",
        "/admin/simple/accounts/",
        json={"accounts": {"u": {"user": {"email": email}}}, "confirm": "delete"},
    )
    assert resp.status_code == 204, resp.text


def first_id(values: dict) -> str:
    return next(iter(values.values()))["id"]


def owner_key(account: dict) -> str:
    return account["api_keys"]["key"]


def add_organization_member(admin_api, *, organization_id, user_id, role) -> None:
    resp = admin_api(
        "POST",
        "/admin/simple/accounts/organizations/memberships/",
        json={
            "membership": {
                "organization_ref": {"id": organization_id},
                "user_ref": {"id": user_id},
                "role": role,
            }
        },
    )
    assert resp.status_code == 200, resp.text


def add_project_member(admin_api, *, project_id, user_id, role) -> None:
    resp = admin_api(
        "POST",
        "/admin/simple/accounts/projects/memberships/",
        json={
            "membership": {
                "project_ref": {"id": project_id},
                "user_ref": {"id": user_id},
                "role": role,
            }
        },
    )
    assert resp.status_code == 200, resp.text


def create_project(admin_api, *, organization_id, name: str) -> str:
    """A project made through the platform admin route, which the instance plan's
    project limit does not apply to. No member gets a project row."""
    resp = admin_api(
        "POST",
        "/admin/simple/accounts/projects/",
        json={
            "project": {
                "name": f"{name}-{uuid4().hex[:6]}",
                "organization_ref": {"id": organization_id},
                "workspace_ref": {"id": organization_id},
                "is_default": False,
            }
        },
    )
    assert resp.status_code == 200, resp.text
    return first_id(resp.json()["accounts"][0]["projects"])


def api_key_for_project(admin_api, *, project_id, user_id) -> str:
    resp = admin_api(
        "POST",
        "/admin/simple/accounts/api-keys/",
        json={
            "options": {"return_api_keys": True},
            "api_key": {
                "project_ref": {"id": project_id},
                "user_ref": {"id": user_id},
            },
        },
    )
    assert resp.status_code == 200, resp.text
    account = resp.json()["accounts"][0]
    return next(iter(account["api_keys"].values()))["value"]


def headers(key: str) -> dict:
    return {"Authorization": f"ApiKey {key}"}


class Team:
    """An owner's organization plus members (label -> role), each with an API key
    scoped to the owner's default project."""

    def __init__(self, admin_api, *, members: dict):
        self.admin_api = admin_api
        self.emails = {"owner": unique_email("owner")}
        self.owner = create_account(admin_api, email=self.emails["owner"])
        self.organization_id = first_id(self.owner["organizations"])
        self.workspace_id = first_id(self.owner["workspaces"])
        self.project_id = first_id(self.owner["projects"])
        self.keys = {"owner": owner_key(self.owner)}
        self.user_ids = {"owner": self.owner["user"]["id"]}
        self.roles = {"owner": "owner"}
        for label, role in members.items():
            self.add(label, role)

    def add(self, label: str, role: str, *, project_row: bool = True) -> None:
        email = unique_email(label)
        account = create_account(self.admin_api, email=email)
        user_id = account["user"]["id"]
        self.emails[label] = email
        self.user_ids[label] = user_id
        self.roles[label] = role
        add_organization_member(
            self.admin_api,
            organization_id=self.organization_id,
            user_id=user_id,
            role=role,
        )
        if project_row:
            add_project_member(
                self.admin_api, project_id=self.project_id, user_id=user_id, role=role
            )
        self.keys[label] = api_key_for_project(
            self.admin_api, project_id=self.project_id, user_id=user_id
        )

    def add_project(self, name: str) -> str:
        """A second project of the organization, through the platform admin route. Every
        member gets a project row with their role, as `POST /projects/` seeds them."""
        project_id = create_project(
            self.admin_api, organization_id=self.organization_id, name=name
        )
        for label, user_id in self.user_ids.items():
            add_project_member(
                self.admin_api,
                project_id=project_id,
                user_id=user_id,
                role=self.roles[label],
            )
        return project_id

    def headers(self, label: str) -> dict:
        return headers(self.keys[label])

    def session(self, label: str) -> dict:
        """The member signed in (`Bearer`). Organization writes (role changes, member
        removal) refuse every API key."""
        return session_headers(
            self.admin_api, user_id=self.user_ids[label], email=self.emails[label]
        )

    def delete(self) -> None:
        for email in self.emails.values():
            delete_account(self.admin_api, email=email)
