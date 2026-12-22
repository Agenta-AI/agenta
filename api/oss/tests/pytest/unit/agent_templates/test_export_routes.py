"""`POST /agent-templates/export/preview` and `POST /agent-templates/export`."""

import json
import zipfile
from contextlib import asynccontextmanager
from tempfile import TemporaryDirectory
from io import BytesIO
from pathlib import Path
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from fastapi import FastAPI, Request
from httpx import ASGITransport, AsyncClient

from oss.src.apis.fastapi.agent_templates import router as router_module
from oss.src.apis.fastapi.agent_templates.router import AgentTemplatesRouter
from oss.src.core.access.dtos import ResourceKind
from oss.src.core.access.permissions.types import Permission
from oss.src.core.agent_templates.archive import PackageTreeWriter, extract_zip
from oss.src.core.agent_templates.catalog import AgentTemplateCatalog
from oss.src.core.agent_templates.dtos import ResolvedTemplateSource
from oss.src.core.agent_templates.parser import TemplatePackageParser
from oss.src.core.agent_templates.sources import package_digest
from oss.src.core.agent_templates.validation import AgentTemplateValidator

from oss.tests.pytest.unit.agent_templates.export_fakes import (
    USER_ID,
    FakeAccess,
    build_world,
)

CATALOG = AgentTemplateCatalog(
    catalog_path=Path(__file__).resolve().parents[4]
    / "src"
    / "resources"
    / "agent_templates"
    / "catalog.json"
)
_METADATA = {
    "key": "seo-assistant",
    "name": "SEO assistant",
    "version": "1.0.0",
    "description": "Plans and reviews SEO articles.",
}


def _app(world, monkeypatch, *, access=None, allowed=True, validator=None):
    monkeypatch.setattr(
        router_module, "check_action_access", AsyncMock(return_value=allowed)
    )
    monkeypatch.setattr(
        router_module,
        "RequestExportAccess",
        lambda project_id: access or FakeAccess(),
    )
    app = FastAPI()

    @app.middleware("http")
    async def add_state(request: Request, call_next):
        request.state.project_id = str(world.project_id)
        request.state.user_id = str(USER_ID)
        return await call_next(request)

    app.include_router(
        AgentTemplatesRouter(
            loader=AsyncMock(),
            catalog=CATALOG,
            exporter=world.exporter,
            validator=validator,
        ).router,
        prefix="/api/agent-templates",
    )
    return app


async def _post(app, path, body, *, project_id=None):
    query = f"?project_id={project_id}" if project_id else ""
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        return await client.post(f"/api/agent-templates{path}{query}", json=body)


def test_export_routes_come_before_the_catalog_fetch():
    world_routes = [
        route.path
        for route in AgentTemplatesRouter(
            loader=AsyncMock(), catalog=CATALOG, exporter=object()
        ).router.routes
    ]

    assert world_routes.index("/export/preview") < world_routes.index("/{key}")
    assert world_routes.index("/export") < world_routes.index("/{key}")


@pytest.mark.asyncio
async def test_preview_answers_the_export_plan(monkeypatch):
    world = await build_world()
    world.put("guides/tone.md", b"Warm.\n")
    app = _app(world, monkeypatch)

    response = await _post(
        app,
        "/export/preview",
        {"agent_id": str(world.agent_id)},
        project_id=world.project_id,
    )

    assert response.status_code == 200
    body = response.json()
    assert body["metadata"]["key"] == "seo-assistant"
    assert set(body) == {
        "metadata",
        "contents",
        "excluded",
        "possible_secrets",
        "is_scan_incomplete",
        "possible_secrets_note",
        "limits",
    }
    assert {e["path"] for e in body["contents"]["agent_files"]} == {
        "guides",
        "guides/tone.md",
    }


@pytest.mark.asyncio
async def test_preview_of_a_hidden_unknown_or_cross_project_agent_is_404(monkeypatch):
    world = await build_world()
    other = await build_world()

    for agent_id, access in (
        (world.agent_id, FakeAccess().deny(ResourceKind.AGENT, world.agent_id)),
        (uuid4(), None),
        (other.agent_id, None),
    ):
        app = _app(world, monkeypatch, access=access)
        response = await _post(app, "/export/preview", {"agent_id": str(agent_id)})
        assert response.status_code == 404


@pytest.mark.asyncio
async def test_both_routes_need_view_workflows_and_the_callers_project(monkeypatch):
    world = await build_world()

    app = _app(world, monkeypatch, allowed=False)
    assert (
        await _post(app, "/export/preview", {"agent_id": str(world.agent_id)})
    ).status_code == 403

    app = _app(world, monkeypatch)
    body = {"agent_id": str(world.agent_id), "metadata": _METADATA, "selection": {}}
    response = await _post(app, "/export", body, project_id=uuid4())
    assert response.status_code == 403


@pytest.mark.asyncio
async def test_export_streams_a_validated_zip_with_its_identity_headers(monkeypatch):
    world = await build_world()
    world.put("guides/style-guide.md", b"# Style\n")
    world.put("guides/tone.md", b"Warm.\n")
    world.put("notes/brand-voice.md", b"Short.\n")
    world.put("notes/customer-call.md", b"Call.\n")
    app = _app(world, monkeypatch)

    response = await _post(
        app,
        "/export",
        {
            "agent_id": str(world.agent_id),
            "metadata": _METADATA,
            "selection": {
                "include_agent_file_paths": [
                    "guides/style-guide.md",
                    "guides/tone.md",
                    "notes/brand-voice.md",
                ]
            },
        },
    )

    assert response.status_code == 200
    assert response.headers["content-type"] == "application/zip"
    assert (
        response.headers["content-disposition"]
        == 'attachment; filename="seo-assistant-1.0.0.zip"'
    )
    assert response.headers["x-template-key"] == "seo-assistant"
    assert response.headers["x-template-version"] == "1.0.0"
    assert response.headers["x-template-digest"].startswith("sha256:")
    with zipfile.ZipFile(BytesIO(response.content)) as archive:
        names = archive.namelist()
    assert sorted(n for n in names if "/files/" in n) == [
        "ai.agenta/agents/seo-assistant/files/guides/style-guide.md",
        "ai.agenta/agents/seo-assistant/files/guides/tone.md",
        "ai.agenta/agents/seo-assistant/files/notes/brand-voice.md",
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "selection, access",
    [
        ({"include_agent_file_paths": ["guides"]}, None),
        ({"include_mcp_server_names": ["firecrawl"]}, None),
        (
            {"include_connection_keys": ["docs-mcp"], "include_mcp_server_names": []},
            None,
        ),
        (
            {"include_automation_keys": ["weekly-plan"]},
            FakeAccess(denied_actions={Permission.VIEW_TRIGGERS}),
        ),
        (
            {"include_agent_file_paths": ["guides/tone.md"]},
            FakeAccess(denied_actions={Permission.VIEW_MOUNTS}),
        ),
    ],
)
async def test_export_refuses_with_template_export_invalid(
    monkeypatch, selection, access
):
    world = await build_world()
    world.put("guides/tone.md", b"Warm.\n")
    app = _app(world, monkeypatch, access=access)

    response = await _post(
        app,
        "/export",
        {
            "agent_id": str(world.agent_id),
            "metadata": _METADATA,
            "selection": selection,
        },
    )

    assert response.status_code == 422
    body = response.json()
    assert body["code"] == "template_export_invalid"
    assert body["retryable"] is False
    assert "next_step" in body
    json.dumps(body)


@pytest.mark.asyncio
async def test_export_of_a_hidden_agent_is_404(monkeypatch):
    world = await build_world()
    app = _app(
        world, monkeypatch, access=FakeAccess().deny(ResourceKind.AGENT, world.agent_id)
    )

    response = await _post(
        app,
        "/export",
        {"agent_id": str(world.agent_id), "metadata": _METADATA, "selection": {}},
    )

    assert response.status_code == 404


class _ZipResolver:
    """Opens the last exported ZIP as the template source, the way the upload and
    session-file stagers open a ZIP: through `extract_zip` into `PackageTreeWriter`."""

    def __init__(self):
        self.content = b""

    @asynccontextmanager
    async def open(self, *, project_id, source, pin=None):
        with TemporaryDirectory() as tmp:
            writer = PackageTreeWriter(Path(tmp) / "package")
            extract_zip(self.content, writer)
            root = writer.finish()
            plugin = json.loads((root / "plugin.json").read_text())
            yield ResolvedTemplateSource(
                source=source,
                root=root,
                version=plugin["version"],
                digest=package_digest(root),
                package_key=plugin["name"],
            )


@pytest.mark.asyncio
async def test_the_exported_zip_passes_the_validate_route(monkeypatch):
    world = await build_world()
    world.put("guides/tone.md", b"Warm.\n")
    resolver = _ZipResolver()
    app = _app(
        world,
        monkeypatch,
        validator=AgentTemplateValidator(
            source_resolver=resolver, package_parser=TemplatePackageParser()
        ),
    )

    exported = await _post(
        app,
        "/export",
        {
            "agent_id": str(world.agent_id),
            "metadata": _METADATA,
            "selection": {"include_agent_file_paths": ["guides/tone.md"]},
        },
    )
    assert exported.status_code == 200
    resolver.content = exported.content

    validated = await _post(
        app, "/validate", {"source": {"kind": "internal", "key": "seo-assistant"}}
    )

    assert validated.status_code == 200
    body = validated.json()
    assert body["valid"] is True and body["issues"] == []
    assert body["version"] == "1.0.0"
    assert body["digest"] == exported.headers["x-template-digest"]


@pytest.mark.asyncio
async def test_a_storage_failure_during_export_answers_503(monkeypatch):
    from miniopy_async.error import InvalidResponseError

    world = await build_world()
    world.put("guides/tone.md", b"Warm.\n")
    inner = world.mounts

    class _Failing:
        def __getattr__(self, name):
            return getattr(inner, name)

        async def read_file_bytes(self, **kwargs):
            raise InvalidResponseError(502, "text/html", "<html/>")

    world.exporter._mounts = _Failing()
    app = _app(world, monkeypatch)

    response = await _post(
        app,
        "/export",
        {
            "agent_id": str(world.agent_id),
            "metadata": _METADATA,
            "selection": {"include_agent_file_paths": ["guides/tone.md"]},
        },
    )

    assert response.status_code == 503
    body = response.json()
    assert body["code"] == "template_export_storage_unavailable"
    assert body["retryable"] is True and body["next_step"]
