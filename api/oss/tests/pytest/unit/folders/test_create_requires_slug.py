"""`POST /folders/` needs a `slug`: the server builds the folder's path from it, so a
create without one is a validation error (422), not a 500 from the path check."""

from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import ValidationError

import oss.src.apis.fastapi.folders.router as router_module
from oss.src.apis.fastapi.folders.router import FoldersRouter
from oss.src.core.folders.service import FoldersService
from oss.src.core.folders.types import Folder, FolderCreate, FolderEdit


class _InMemoryDAO:
    def __init__(self):
        self.created = []

    async def create(self, *, project_id, user_id, folder_create):
        self.created.append(folder_create)
        return Folder(
            id=uuid4(),
            name=folder_create.name,
            slug=folder_create.slug,
            path=folder_create.slug,
        )


@pytest.fixture
def dao(monkeypatch):
    async def _may_edit(**_kwargs):
        return True

    monkeypatch.setattr(router_module, "check_action_access", _may_edit)
    return _InMemoryDAO()


def _client(dao) -> TestClient:
    app = FastAPI()

    @app.middleware("http")
    async def principal(request, call_next):
        request.state.user_id = str(uuid4())
        request.state.project_id = str(uuid4())
        return await call_next(request)

    router = FoldersRouter(folders_service=FoldersService(folders_dao=dao))
    app.include_router(router.router, prefix="/folders")
    return TestClient(app, raise_server_exceptions=False)


def test_create_without_a_slug_answers_422_naming_slug(dao):
    response = _client(dao).post("/folders/", json={"folder": {"name": "Support"}})

    assert response.status_code == 422
    locations = [error["loc"] for error in response.json()["detail"]]
    assert ["body", "folder", "slug"] in locations
    assert dao.created == []


def test_create_with_a_null_slug_answers_422(dao):
    response = _client(dao).post(
        "/folders/", json={"folder": {"name": "Support", "slug": None}}
    )

    assert response.status_code == 422
    assert dao.created == []


def test_create_with_a_slug_returns_the_folder(dao):
    response = _client(dao).post(
        "/folders/", json={"folder": {"name": "Support", "slug": "support"}}
    )

    assert response.status_code == 200
    body = response.json()
    assert body["count"] == 1
    assert body["folder"]["slug"] == "support"
    assert body["folder"]["path"] == "support"


def test_create_still_rejects_a_slug_that_is_not_url_safe(dao):
    response = _client(dao).post(
        "/folders/", json={"folder": {"name": "Support", "slug": "not url safe"}}
    )

    assert response.status_code == 422
    assert dao.created == []


def test_edit_keeps_the_slug_optional():
    assert FolderEdit(id=uuid4(), name="Support").slug is None
    with pytest.raises(ValidationError):
        FolderCreate(name="Support")
