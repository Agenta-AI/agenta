"""`AgentTemplateExporter`: preview, selection rules, bounded scanning, the deterministic
zip, and the create-only folder claim of the session-directory export."""

import asyncio
import json
import zipfile
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4

import pytest

from oss.src.core.access.dtos import ResourceKind
from oss.src.core.access.permissions.types import Permission
from oss.src.core.agent_templates.archive import PackageTreeWriter, extract_zip
from oss.src.core.agent_templates.compiler import TemplateCompiler
from oss.src.core.agent_templates.dtos import (
    AgentTemplateExportMetadata,
    AgentTemplateExportSelection,
    InternalTemplateSource,
    ResolvedTemplateSource,
)
from oss.src.core.agent_templates.exceptions import (
    TemplateExportAgentNotFound,
    TemplateExportDriveError,
    TemplateExportInvalid,
    TemplateExportSelectionDenied,
)
from miniopy_async.error import InvalidResponseError

from oss.src.core.agent_templates.dtos import AgentTemplateExportPermissions
from oss.src.core.agent_templates.exporter import (
    MAX_PREVIEW_SCAN_BYTES,
    _merge_permissions,
)
from oss.src.core.agent_templates.models import TemplateBindingPlan
from oss.src.core.agent_templates.parser import TemplatePackageParser
from oss.src.core.agent_templates.sources import package_digest
from oss.src.core.agent_templates.validation import AgentTemplateValidator
from oss.src.core.mounts.types import MountPreconditionFailed, MountStorageUnavailable
from oss.src.core.store.types import StoreObjectTooLarge
from oss.src.core.workflows.dtos import (
    WorkflowArtifactFlags,
    WorkflowRevisionData,
)

from unit.test_mounts_file_ops import _BUCKET

from oss.tests.pytest.unit.agent_templates.export_fakes import (
    BRAND_VOICE_SKILL_ID,
    INSTRUCTIONS,
    FakeAccess,
    build_world,
    schedule,
)

MIB = 1024 * 1024
# Assembled at run time so secret scanners never see a key-shaped literal.
_AWS_KEY = "AK" + "IA" + "IOSFODNN7" + "EXAMPLE"


def _metadata(**overrides) -> AgentTemplateExportMetadata:
    return AgentTemplateExportMetadata(
        **{
            "key": "seo-assistant",
            "name": "SEO assistant",
            "version": "1.0.0",
            "description": "Plans and reviews SEO articles.",
            **overrides,
        }
    )


async def _preview(world, access=None):
    return await world.exporter.preview(
        project_id=world.project_id,
        agent_id=world.agent_id,
        access=access or FakeAccess(),
    )


async def _zip(world, selection=None, access=None, metadata=None):
    return await world.exporter.export_zip(
        project_id=world.project_id,
        agent_id=world.agent_id,
        access=access or FakeAccess(),
        metadata=metadata or _metadata(),
        selection=selection or AgentTemplateExportSelection(),
    )


def _unzip(content: bytes) -> dict[str, bytes]:
    with zipfile.ZipFile(BytesIO(content)) as archive:
        return {info.filename: archive.read(info) for info in archive.infolist()}


# -- preview --------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_preview_lists_every_section_and_omits_project_bindings():
    world = await build_world()
    world.put("guides/style-guide.md", b"# Style\n")
    world.put("guides/tone.md", b"Warm.\n")
    world.put("notes/brand-voice.md", b"Short.\n")
    world.put(".tools/setup.sh", b"echo hi\n")
    world.put("reports/q1.pdf", b"x" * (2 * MIB))

    result = await _preview(world)

    assert result.metadata.model_dump() == {
        "key": "seo-assistant",
        "name": "SEO assistant",
        "version": "1.0.0",
        "description": "Plans and reviews SEO articles.",
    }
    assert result.contents.instructions.content == INSTRUCTIONS
    # The platform skill is supplied by Agenta and left out without a note.
    assert [s.name for s in result.contents.skills] == ["article-brief", "brand-voice"]
    assert [s.name for s in result.contents.mcp_servers] == ["docs-mcp"]
    assert result.contents.mcp_servers[0].url == "https://docs.example.com/mcp"
    connections = {c.key: c for c in result.contents.connections}
    assert set(connections) == {"github", "docs-mcp"}
    assert connections["github"].permissions.model_dump() == {
        "default": "allow",
        "tools": {"X": "ask"},
    }
    assert connections["docs-mcp"].permissions.default == "ask"
    assert [(a.key, a.trigger_type) for a in result.contents.automations] == [
        ("new-issue", "subscription"),
        ("weekly-plan", "schedule"),
    ]
    excluded = {(item.kind, item.name) for item in result.excluded}
    assert ("mcp_server", "firecrawl") in excluded
    assert ("connection", "firecrawl") in excluded
    assert ("automation", "New message") in excluded
    assert ("runtime_setting", "llm") in excluded
    assert ("tool", "calculator") in excluded
    dumped = result.model_dump_json()
    for binding in (
        "github-acme",
        "{secret}",
        str(world.connections.connections[0].id),
    ):
        assert binding not in dumped

    files = {entry.path: entry for entry in result.contents.agent_files}
    assert files[".tools"].is_folder and not files[".tools"].is_selectable
    assert files[".tools"].reason == "Internal tools folder."
    assert ".tools/setup.sh" not in files
    assert files["reports/q1.pdf"].is_selectable is False
    assert files["reports/q1.pdf"].reason == "Larger than the 1 MiB per-file limit."
    assert files["guides"].is_folder and files["guides"].is_selectable
    assert files["guides/style-guide.md"].size == len(b"# Style\n")
    assert result.contents.is_agent_files_truncated is False
    assert result.is_scan_incomplete is False
    assert result.limits.max_file_bytes == MIB


@pytest.mark.asyncio
async def test_possible_secret_paths_tell_instructions_from_a_home_file_named_agents_md():
    world = await build_world()
    world.put("AGENTS.md", b"# notes\n")
    world.put("docs/AGENTS.md", b"token gh" + b"p_" + b"a" * 36 + b"\n")

    result = await _preview(world)

    paths = {(item.code, item.path, item.line) for item in result.possible_secrets}
    assert ("openai_api_key", "ai.agenta/agents/seo-assistant/AGENTS.md", 3) in paths
    assert (
        "github_token",
        "ai.agenta/agents/seo-assistant/files/docs/AGENTS.md",
        1,
    ) in paths
    # The email and the channel id in the instructions are company details, not secrets.
    assert {item.code for item in result.possible_secrets} == {
        "openai_api_key",
        "github_token",
    }
    files = {entry.path: entry for entry in result.contents.agent_files}
    # A root AGENTS.md is a reserved workspace path and cannot be exported.
    assert files["AGENTS.md"].is_selectable is False


@pytest.mark.asyncio
async def test_binary_files_are_marked_after_the_scan_reads_them():
    world = await build_world()
    world.put("data/blob.bin", b"\x00\x01\x02")
    world.put("data/latin1.txt", "caf\xe9".encode("latin-1"))

    files = {e.path: e for e in (await _preview(world)).contents.agent_files}

    assert files["data/blob.bin"].reason == "Binary or non-UTF-8 file."
    assert files["data/latin1.txt"].is_selectable is False


@pytest.mark.asyncio
async def test_binary_file_types_are_marked_without_using_the_read_budget():
    world = await build_world()
    body = b"\x00" + b"x" * (MIB - 1)
    images = [f"images/{index}.PNG" for index in range(9)]
    for name in images:
        world.put(name, body)
    world.put("templates/agent-1.0.0.zip", body)

    result = await _preview(world)

    files = {e.path: e for e in result.contents.agent_files}
    for name in [*images, "templates/agent-1.0.0.zip"]:
        assert files[name].is_selectable is False
        assert files[name].reason == "Binary or non-UTF-8 file."
    assert result.is_scan_incomplete is False


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "denied, kind",
    [
        (Permission.VIEW_TRIGGERS, "automation"),
        (Permission.VIEW_MCP_ENDPOINTS, "mcp_server"),
        (Permission.VIEW_MOUNTS, "agent_files"),
    ],
)
async def test_preview_omits_a_section_the_caller_may_not_read(denied, kind):
    world = await build_world()
    world.put("guides/tone.md", b"Warm.\n")

    result = await _preview(world, FakeAccess(denied_actions={denied}))

    assert any(item.kind == kind for item in result.excluded)
    dumped = result.model_dump_json()
    if kind == "automation":
        assert result.contents.automations == []
        assert "Weekly plan" not in dumped
    if kind == "mcp_server":
        assert result.contents.mcp_servers == []
        assert "docs.example.com" not in dumped
        assert "firecrawl" not in dumped
        assert [c.key for c in result.contents.connections] == ["github"]
    if kind == "agent_files":
        assert result.contents.agent_files == []
        assert "tone.md" not in dumped


@pytest.mark.asyncio
async def test_preview_hides_files_when_the_drive_or_its_agent_share_is_denied():
    world = await build_world()
    world.put("guides/tone.md", b"Warm.\n")
    for access in (
        FakeAccess().deny(ResourceKind.MOUNT, world.drive.id),
        FakeAccess().deny(ResourceKind.AGENT, world.agent_id, Permission.VIEW_MOUNTS),
    ):
        result = await _preview(world, access)

        assert result.contents.agent_files == []
        assert [item.kind for item in result.excluded].count("agent_files") == 1


@pytest.mark.asyncio
async def test_hidden_unknown_and_cross_project_agents_are_not_found():
    world = await build_world()
    other = await build_world()

    cases = [
        (world, FakeAccess().deny(ResourceKind.AGENT, world.agent_id)),
        (world, FakeAccess(denied_actions={Permission.VIEW_WORKFLOWS})),
    ]
    for case_world, access in cases:
        with pytest.raises(TemplateExportAgentNotFound):
            await _preview(case_world, access)
    with pytest.raises(TemplateExportAgentNotFound):
        await world.exporter.preview(
            project_id=world.project_id, agent_id=other.agent_id, access=FakeAccess()
        )
    with pytest.raises(TemplateExportAgentNotFound):
        await world.exporter.preview(
            project_id=world.project_id, agent_id=uuid4(), access=FakeAccess()
        )
    world.workflows.revisions[world.agent_id].flags.is_agent = False
    with pytest.raises(TemplateExportAgentNotFound):
        await _preview(world)


# -- bounded preview ------------------------------------------------------------------


@pytest.mark.asyncio
async def test_a_wide_drive_is_truncated_and_reported_without_an_exact_count():
    world = await build_world()
    for index in range(2_100):
        world.put(f"f-{index:05d}.md", b"x")

    result = await _preview(world)

    assert len(result.contents.agent_files) == 2000
    assert result.contents.is_agent_files_truncated is True
    assert result.is_scan_incomplete is True
    note = result.possible_secrets_note
    assert note and "preview limit" in note
    assert not any(char.isdigit() for char in note)


class _OverflowingReads:
    """Wraps a mounts service: every read overflows its limit, the way a file that grew
    after listing does when the store sends no Content-Length."""

    def __init__(self, inner, *, overflow=None, delay=None, failing=None):
        self._inner = inner
        self.overflow = overflow or set()
        self.failing = failing or set()
        self.failing_error = MountStorageUnavailable
        self.delay = delay or {}
        self.reads: list[tuple[str, int]] = []
        self.active = 0
        self.max_active = 0

    def __getattr__(self, name):
        return getattr(self._inner, name)

    async def read_file_bytes(self, *, project_id, mount_id, path, max_bytes=None):
        self.reads.append((path, max_bytes))
        self.active += 1
        self.max_active = max(self.max_active, self.active)
        try:
            if path in self.delay:
                await asyncio.sleep(self.delay[path])
            if path in self.overflow:
                await asyncio.sleep(0.01)
                raise StoreObjectTooLarge(max_bytes)
            if path in self.failing:
                raise self.failing_error()
            return await self._inner.read_file_bytes(
                project_id=project_id, mount_id=mount_id, path=path, max_bytes=max_bytes
            )
        finally:
            self.active -= 1


@pytest.mark.asyncio
async def test_overflowing_reads_keep_their_whole_reservation_charged():
    world = await build_world()
    names = [f"grew-{index}.md" for index in range(9)]
    for name in names:
        world.put(name, b"x")
    reads = _OverflowingReads(world.mounts, overflow=set(names))
    world.exporter._mounts = reads

    result = await _preview(world)

    files = {e.path: e for e in result.contents.agent_files}
    limit = MIB + 1
    # Seven full reservations, then one smaller one with what is left; nothing is refunded.
    assert sorted(max_bytes for _, max_bytes in reads.reads) == sorted(
        [MIB] * 7 + [MAX_PREVIEW_SCAN_BYTES - 7 * limit - 1]
    )
    assert sum(max_bytes + 1 for _, max_bytes in reads.reads) == MAX_PREVIEW_SCAN_BYTES
    too_large = [
        e for e in files.values() if e.reason == "Larger than the 1 MiB per-file limit."
    ]
    assert len(too_large) == 7
    # The read cut short by the scan budget leaves the file selectable but unscanned.
    assert sum(1 for e in files.values() if e.is_selectable) == 2
    assert result.is_scan_incomplete is True
    assert "read limit" in result.possible_secrets_note
    assert reads.max_active <= 8


@pytest.mark.asyncio
async def test_seven_slow_small_reads_and_one_large_file_are_all_scanned():
    world = await build_world()
    small = [f"a-{index}.md" for index in range(7)]
    for name in small:
        world.put(name, b"note\n")
    big = (_AWS_KEY + "\n").encode() + b"y" * (MIB - 21)
    assert len(big) == MIB
    world.put("z-big.md", big)
    reads = _OverflowingReads(world.mounts, delay={name: 0.05 for name in small})
    world.exporter._mounts = reads

    result = await _preview(world)

    assert result.is_scan_incomplete is False
    assert result.possible_secrets_note is None
    assert {path for path, _ in reads.reads} == {*small, "z-big.md"}
    assert all(max_bytes == MIB for _, max_bytes in reads.reads)
    assert any(
        item.path == "ai.agenta/agents/seo-assistant/files/z-big.md"
        for item in result.possible_secrets
    )
    files = {e.path: e for e in result.contents.agent_files}
    assert files["z-big.md"].is_selectable is True


# -- zip export -----------------------------------------------------------------------


def _full_selection(**overrides) -> AgentTemplateExportSelection:
    return AgentTemplateExportSelection(
        **{
            "include_agent_file_paths": [
                "guides/style-guide.md",
                "guides/tone.md",
                "notes/brand-voice.md",
            ],
            **overrides,
        }
    )


async def _world_with_files():
    world = await build_world()
    world.put("guides/style-guide.md", b"# Style\n")
    world.put("guides/tone.md", b"Warm.\n")
    world.put("notes/brand-voice.md", b"Short.\n")
    world.put("notes/customer-call.md", b"Call notes.\n")
    world.put(".tools/setup.sh", b"echo hi\n")
    return world


@pytest.mark.asyncio
async def test_zip_is_deterministic_and_round_trips_through_validate_and_load():
    world = await _world_with_files()

    first = await _zip(world, _full_selection())
    second = await _zip(world, _full_selection())

    assert first.content == second.content
    assert first.filename == "seo-assistant-1.0.0.zip"
    members = _unzip(first.content)
    assert sorted(members) == list(members)
    assert {
        path
        for path in members
        if path.startswith("ai.agenta/agents/seo-assistant/files/")
    } == {
        "ai.agenta/agents/seo-assistant/files/guides/style-guide.md",
        "ai.agenta/agents/seo-assistant/files/guides/tone.md",
        "ai.agenta/agents/seo-assistant/files/notes/brand-voice.md",
    }
    with zipfile.ZipFile(BytesIO(first.content)) as archive:
        for info in archive.infolist():
            assert info.date_time == (2020, 1, 1, 0, 0, 0)
            assert (info.external_attr >> 16) & 0o777 == 0o644

    with TemporaryDirectory() as tmp:
        writer = PackageTreeWriter(Path(tmp) / "package")
        extract_zip(first.content, writer)
        root = writer.finish()
        assert package_digest(root) == first.digest
        resolved = ResolvedTemplateSource(
            source=InternalTemplateSource(key="seo-assistant"),
            root=root,
            version="1.0.0",
            digest=first.digest,
            package_key="seo-assistant",
        )
        package = TemplatePackageParser().parse(resolved)

        class _Resolver:
            def open(self, **_):
                class _Context:
                    async def __aenter__(self_inner):
                        return resolved

                    async def __aexit__(self_inner, *args):
                        return False

                return _Context()

        validation = await AgentTemplateValidator(
            source_resolver=_Resolver(), package_parser=TemplatePackageParser()
        ).validate(project_id=world.project_id, source=resolved.source)
        assert validation.valid is True and validation.issues == []
        assert validation.digest == first.digest

    assert package.agent.instructions == INSTRUCTIONS
    assert [skill.name for skill in package.skills] == ["article-brief", "brand-voice"]
    assert package.skills[0].files[0].path == "references/outline.md"
    assert set(package.mcp_servers) == {"docs-mcp"}
    assert [c.key for c in package.agent.connections] == ["docs-mcp", "github"]
    assert {a.key for a in package.agent.automations} == {"new-issue", "weekly-plan"}
    assert {f.path for f in package.workspace.files} == {
        "guides/style-guide.md",
        "guides/tone.md",
        "notes/brand-voice.md",
    }
    compiled = TemplateCompiler().compile(
        package=package,
        base_revision=WorkflowRevisionData(
            parameters={"agent": {"llm": {"model": "openai/gpt-5"}}}
        ),
        bindings=TemplateBindingPlan(),
        installed_skills=[],
        first_message="Set up the agent.",
    )
    assert compiled.revision_data.parameters["agent"]["instructions"]["agents_md"] == (
        INSTRUCTIONS
    )
    manifest = json.loads(members["ai.agenta/agents.json"])
    dumped = json.dumps(manifest) + members["plugin.json"].decode()
    assert "github-acme" not in dumped and "{secret}" not in dumped


@pytest.mark.asyncio
async def test_a_possible_secret_never_blocks_the_zip():
    world = await build_world()

    archive = await _zip(world)

    assert (
        b"sk-proj-"
        in _unzip(archive.content)["ai.agenta/agents/seo-assistant/AGENTS.md"]
    )


@pytest.mark.asyncio
async def test_unchecked_instructions_and_empty_lists_export_a_bare_agent():
    world = await build_world()

    archive = await _zip(
        world,
        AgentTemplateExportSelection(
            include_instructions=False,
            include_skill_names=[],
            include_connection_keys=[],
            include_mcp_server_names=[],
            include_automation_keys=[],
        ),
        metadata=_metadata(key="bare", version="2.0.0-beta.1"),
    )

    members = _unzip(archive.content)
    assert sorted(members) == [
        "ai.agenta/agents.json",
        "ai.agenta/agents/bare/AGENTS.md",
        "plugin.json",
    ]
    assert members["ai.agenta/agents/bare/AGENTS.md"] == b""
    assert json.loads(members["plugin.json"])["version"] == "2.0.0-beta.1"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "path, reason",
    [
        ("guides", "This is a folder; select its files."),
        (".tools/setup.sh", "Internal tools folder."),
        ("AGENTS.md", "Reserved startup or configuration path."),
        ("data/blob.bin", "Binary or non-UTF-8 file."),
        ("grown.md", "Larger than the 1 MiB per-file limit."),
        ("missing.md", "The file does not exist."),
        ("../escape.md", "This path cannot be stored in a template."),
    ],
)
async def test_export_takes_leaf_files_only_and_rechecks_live_bytes(path, reason):
    world = await _world_with_files()
    world.put("AGENTS.md", b"# notes\n")
    world.put("data/blob.bin", b"\x00\x01")
    world.put("grown.md", b"x" * (MIB + 1))

    with pytest.raises(TemplateExportInvalid) as caught:
        await _zip(world, AgentTemplateExportSelection(include_agent_file_paths=[path]))

    assert caught.value.code == "template_export_invalid"
    assert caught.value.details["reason"] == reason
    assert caught.value.details["value"] == path


@pytest.mark.asyncio
async def test_a_connection_on_an_excluded_mcp_server_never_blocks_the_default_export():
    world = await build_world()

    archive = await _zip(world)

    manifest = json.loads(_unzip(archive.content)["ai.agenta/agents.json"])
    keys = [c["key"] for c in manifest["agents"]["seo-assistant"]["connections"]]
    assert keys == ["docs-mcp", "github"]
    assert "firecrawl" not in json.dumps(manifest)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "selection",
    [
        {"include_mcp_server_names": ["firecrawl"]},
        {"include_connection_keys": ["firecrawl"]},
        {"include_connection_keys": ["docs-mcp"], "include_mcp_server_names": []},
        {"include_automation_keys": ["new-issue"], "include_connection_keys": []},
        {"include_automation_keys": ["new-message"]},
        {"include_skill_names": ["build-an-agent"]},
        {"include_skill_names": ["article-brief", "article-brief"]},
    ],
)
async def test_an_inconsistent_or_excluded_explicit_selection_is_refused(selection):
    world = await build_world()

    with pytest.raises(TemplateExportInvalid) as caught:
        await _zip(world, AgentTemplateExportSelection(**selection))

    assert not isinstance(caught.value, TemplateExportSelectionDenied)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "denied, selection",
    [
        (Permission.VIEW_TRIGGERS, {"include_automation_keys": ["weekly-plan"]}),
        (Permission.VIEW_MCP_ENDPOINTS, {"include_mcp_server_names": ["docs-mcp"]}),
        (Permission.VIEW_MOUNTS, {"include_agent_file_paths": ["guides/tone.md"]}),
    ],
)
async def test_an_explicit_part_of_an_unreadable_section_is_refused(denied, selection):
    world = await _world_with_files()
    access = FakeAccess(denied_actions={denied})

    with pytest.raises(TemplateExportSelectionDenied):
        await _zip(world, AgentTemplateExportSelection(**selection), access=access)

    # Leaving the unreadable section to its default still exports the rest.
    await _zip(world, access=access)


@pytest.mark.asyncio
async def test_package_limits_are_refused_as_an_invalid_export():
    world = await build_world()
    paths = []
    for index in range(5):
        world.put(f"big/{index}.md", b"z" * (MIB - 10))
        paths.append(f"big/{index}.md")

    reads = _OverflowingReads(world.mounts)
    world.exporter._mounts = reads

    with pytest.raises(TemplateExportInvalid) as caught:
        await _zip(world, AgentTemplateExportSelection(include_agent_file_paths=paths))

    assert caught.value.details["reason"] == (
        "The selected files exceed the 4 MiB package limit."
    )
    # Three files fit; the fourth read is capped at what is left and the fifth never runs.
    assert [path for path, _ in reads.reads] == paths[:4]
    assert reads.reads[3][1] < MIB - 10
    assert sum(max_bytes for _, max_bytes in reads.reads) <= 4 * MIB
    # Three files buffered whole, the fourth at most its limit plus the probe byte.
    assert 3 * (MIB - 10) + reads.reads[3][1] + 1 <= 4 * MIB + 1


# -- session directory export ---------------------------------------------------------


async def _to_dir(world, mount, *, selection=None, metadata=None, parent_dir=None):
    return await world.exporter.export_to_directory(
        project_id=world.project_id,
        agent_id=world.agent_id,
        access=FakeAccess(),
        mount_id=mount.id,
        parent_dir=parent_dir,
        metadata=metadata,
        selection=selection,
    )


@pytest.mark.asyncio
async def test_directory_export_writes_the_validated_package_into_a_new_folder():
    world = await _world_with_files()
    mount = await world.session_mount()
    world.suffixes = ["7f3a9c12"]

    result = await _to_dir(world, mount, selection=_full_selection())

    assert result.output_dir == "templates/seo-assistant-7f3a9c12"
    written = world.files(mount, "templates/seo-assistant-7f3a9c12/")
    assert sorted(path.split("/", 2)[2] for path in written) == result.files
    assert "plugin.json" in result.files
    assert result.digest.startswith("sha256:")
    assert {(s.code, s.path) for s in result.possible_secrets} == {
        ("openai_api_key", "ai.agenta/agents/seo-assistant/AGENTS.md")
    }
    assert any(item.kind == "mcp_server" for item in result.excluded)


@pytest.mark.asyncio
async def test_a_key_in_automation_inputs_is_reported_in_preview_and_directory_export():
    world = await build_world()
    world.triggers.schedules.append(
        schedule(
            artifact_id=world.agent_id,
            name="With key",
            cron="0 9 * * *",
            inputs_fields={"token": "sk-" + "proj-" + "a1B2" * 8},
        )
    )
    mount = await world.session_mount()
    world.suffixes = ["7f3a9c12"]

    preview = await _preview(world)
    result = await _to_dir(world, mount)

    for found in (preview.possible_secrets, result.possible_secrets):
        assert ("openai_api_key", "ai.agenta/agents.json") in {
            (item.code, item.path) for item in found
        }
        assert all("a1B2" not in item.excerpt for item in found)


@pytest.mark.asyncio
async def test_concurrent_exports_forced_to_one_suffix_never_mix_files():
    world = await build_world()
    mount = await world.session_mount()
    world.suffixes = ["same", "same", "other", "third"]
    # Both calls must see the `same` folder empty before either claims it, so only the
    # create-only `plugin.json` write can decide between them.
    barrier = _EmptyFolderBarrier(world.mounts, suffix="-same", parties=2)
    world.exporter._mounts = barrier

    with_skill, without_skill = await asyncio.gather(
        _to_dir(world, mount),
        _to_dir(
            world, mount, selection=AgentTemplateExportSelection(include_skill_names=[])
        ),
    )

    assert barrier.arrived == 2
    # Only the create-only condition decides the contested folder: one claim is
    # written, the other is refused. Without `if_none_match_any` both would be written.
    assert sorted(barrier.claims) == [(True, "refused"), (True, "written")]
    assert with_skill.output_dir != without_skill.output_dir
    for result in (with_skill, without_skill):
        written = world.files(mount, result.output_dir + "/")
        assert sorted(path[len(result.output_dir) + 1 :] for path in written) == (
            result.files
        )
    assert any(f.startswith("skills/") for f in with_skill.files)
    assert not any(f.startswith("skills/") for f in without_skill.files)


@pytest.mark.asyncio
async def test_a_prefix_holding_a_leftover_file_gets_no_plugin_json():
    world = await build_world()
    mount = await world.session_mount()
    world.put("templates/seo-assistant-busy/notes.md", b"mine", mount=mount)
    world.suffixes = ["busy", "free"]

    result = await _to_dir(world, mount)

    assert result.output_dir == "templates/seo-assistant-free"
    assert world.files(mount, "templates/seo-assistant-busy/") == {
        "templates/seo-assistant-busy/notes.md": b"mine"
    }


@pytest.mark.asyncio
async def test_five_refused_claims_answer_a_drive_error():
    world = await build_world()
    mount = await world.session_mount()
    world.suffixes = [f"s{index}" for index in range(6)]
    for index in range(6):
        world.put(f"templates/seo-assistant-s{index}/x.md", b"x", mount=mount)

    with pytest.raises(TemplateExportDriveError):
        await _to_dir(world, mount)

    assert world.suffixes == ["s5"]


class _RacingMounts:
    """Adds a file to the claimed folder right after `plugin.json` is written, the race
    the post-claim check exists for; fails one later write when asked to."""

    def __init__(
        self,
        inner,
        world,
        mount,
        *,
        race_once=False,
        fail_write=None,
        drop_claim_once=False,
        replace_claim_once=False,
        write_error=None,
    ):
        self._inner = inner
        self.replace_claim_once = replace_claim_once
        self.write_error = write_error
        self.drop_claim_once = drop_claim_once
        self._world = world
        self._mount = mount
        self.race_once = race_once
        self.fail_write = fail_write
        self.writes: list[str] = []
        self.deletes = 0

    def __getattr__(self, name):
        return getattr(self._inner, name)

    async def delete_path(self, **kwargs):
        self.deletes += 1
        return await self._inner.delete_path(**kwargs)

    async def write_file(self, **kwargs):
        path = kwargs["path"]
        if self.fail_write and path.endswith(self.fail_write):
            self.fail_write = None
            raise (self.write_error or MountStorageUnavailable)()
        written = await self._inner.write_file(**kwargs)
        self.writes.append(path)
        if self.replace_claim_once and path.endswith("/plugin.json"):
            self.replace_claim_once = False
            # Another writer replaces our manifest between the claim and the listing.
            self._world.put(path, b'{"name": "someone-else"}', mount=self._mount)
        if self.drop_claim_once and path.endswith("/plugin.json"):
            self.drop_claim_once = False
            key = self._world.mounts._storage_key(mount=self._mount, path=path)
            del self._world.store._store[_BUCKET][key]
        if self.race_once and path.endswith("/plugin.json"):
            self.race_once = False
            self._world.put(
                path.rsplit("/", 1)[0] + "/intruder.md", b"!", mount=self._mount
            )
        return written


@pytest.mark.asyncio
async def test_a_post_claim_race_leaves_the_folder_untouched_and_moves_on():
    world = await build_world()
    mount = await world.session_mount()
    racing = _RacingMounts(world.mounts, world, mount, race_once=True)
    world.exporter._mounts = racing
    world.suffixes = ["raced", "clean"]

    result = await _to_dir(world, mount)

    assert result.output_dir == "templates/seo-assistant-clean"
    rejected = world.files(mount, "templates/seo-assistant-raced/")
    assert set(rejected) == {
        "templates/seo-assistant-raced/plugin.json",
        "templates/seo-assistant-raced/intruder.md",
    }
    assert racing.deletes == 0
    assert [p for p in racing.writes if "raced" in p] == [
        "templates/seo-assistant-raced/plugin.json"
    ]


@pytest.mark.asyncio
async def test_a_failed_write_answers_a_drive_error_and_a_retry_writes_a_clean_folder():
    world = await build_world()
    mount = await world.session_mount()
    racing = _RacingMounts(world.mounts, world, mount, fail_write="/mcp.json")
    world.exporter._mounts = racing
    world.suffixes = ["broken", "retry"]

    with pytest.raises(TemplateExportDriveError):
        await _to_dir(world, mount)
    result = await _to_dir(world, mount)

    assert result.output_dir == "templates/seo-assistant-retry"
    written = world.files(mount, "templates/seo-assistant-retry/")
    assert sorted(p.split("/", 2)[2] for p in written) == result.files


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "parent_dir", ["/abs", "../up", "a/../b", ".git", "agent-files/x", "x\x01y", 7]
)
async def test_an_unsafe_parent_dir_is_refused_before_anything_is_written(parent_dir):
    world = await build_world()
    mount = await world.session_mount()

    with pytest.raises(TemplateExportInvalid):
        await _to_dir(world, mount, parent_dir=parent_dir)

    assert world.files(mount) == {}


@pytest.mark.asyncio
async def test_partial_metadata_overrides_keep_the_agent_values():
    world = await build_world()
    mount = await world.session_mount()
    world.suffixes = ["v2"]

    result = await _to_dir(
        world, mount, metadata={"version": "2.0.0"}, parent_dir="out"
    )

    assert result.output_dir == "out/seo-assistant-v2"
    assert result.version == "2.0.0"
    with pytest.raises(TemplateExportInvalid):
        await _to_dir(world, mount, metadata={"key": "Not A Key"})


@pytest.mark.asyncio
async def test_a_manifest_removed_after_the_claim_fails_that_attempt():
    world = await build_world()
    mount = await world.session_mount()
    racing = _RacingMounts(world.mounts, world, mount, drop_claim_once=True)
    world.exporter._mounts = racing
    world.suffixes = ["dropped", "kept"]

    result = await _to_dir(world, mount)

    assert result.output_dir == "templates/seo-assistant-kept"
    assert world.files(mount, "templates/seo-assistant-dropped/") == {}
    assert [p for p in racing.writes if "dropped" in p] == [
        "templates/seo-assistant-dropped/plugin.json"
    ]


@pytest.mark.asyncio
async def test_a_failed_store_read_does_not_fail_the_preview():
    world = await build_world()
    for name in ("a.md", "broken.md", "c.md"):
        world.put(name, b"note\n")
    world.exporter._mounts = _OverflowingReads(world.mounts, failing={"broken.md"})

    result = await _preview(world)

    files = {e.path: e for e in result.contents.agent_files}
    assert set(files) == {"a.md", "broken.md", "c.md"}
    assert files["broken.md"].is_selectable is True
    assert result.is_scan_incomplete is True
    assert result.possible_secrets_note == (
        "Some agent files could not be read for scanning."
    )


_MANY_KEYS = "".join(f"key {index} {_AWS_KEY}\n" for index in range(250))


@pytest.mark.asyncio
async def test_more_than_two_hundred_possible_secrets_are_reported_as_cut():
    world = await build_world()
    world.put("notes/keys.md", _MANY_KEYS.encode())

    result = await _preview(world)

    assert len(result.possible_secrets) == 200
    assert result.is_scan_incomplete is True
    assert "More than 200 possible secrets" in result.possible_secrets_note
    assert "preview" not in result.possible_secrets_note


@pytest.mark.asyncio
async def test_the_cap_is_reported_without_a_readable_drive():
    world = await build_world()
    agent = world.workflows.revisions[world.agent_id].data.parameters["agent"]
    agent["instructions"]["agents_md"] = _MANY_KEYS

    result = await _preview(world, FakeAccess(denied_actions={Permission.VIEW_MOUNTS}))

    assert len(result.possible_secrets) == 200
    assert result.is_scan_incomplete is True
    assert "More than 200 possible secrets" in result.possible_secrets_note


@pytest.mark.asyncio
async def test_the_cap_and_a_failed_read_share_one_note():
    world = await build_world()
    agent = world.workflows.revisions[world.agent_id].data.parameters["agent"]
    agent["instructions"]["agents_md"] = _MANY_KEYS
    world.put("broken.md", b"x")
    world.exporter._mounts = _OverflowingReads(world.mounts, failing={"broken.md"})

    result = await _preview(world)

    assert result.possible_secrets_note == (
        "Some agent files could not be read for scanning. More than 200 possible "
        "secrets were found; only the first 200 are shown."
    )


@pytest.mark.asyncio
async def test_the_folder_export_reports_the_cap():
    world = await build_world()
    agent = world.workflows.revisions[world.agent_id].data.parameters["agent"]
    agent["instructions"]["agents_md"] = _MANY_KEYS
    mount = await world.session_mount()

    result = await _to_dir(world, mount)

    assert len(result.possible_secrets) == 200
    assert result.is_scan_incomplete is True
    assert "More than 200 possible secrets" in result.possible_secrets_note


def _github_tool(policy):
    return {
        "type": "gateway_connection",
        "connection": {"provider": "composio", "integration": "github", "slug": "gh"},
        "policy": {"permissions": policy},
    }


@pytest.mark.asyncio
async def test_connection_permissions_do_not_depend_on_tool_order():
    first = _github_tool({"default": "allow", "tools": {"A": "allow", "B": "ask"}})
    second = _github_tool({"default": "ask", "tools": {"A": "deny", "C": "allow"}})
    results = []
    for tools in ([first, second], [second, first]):
        world = await build_world()
        agent = world.workflows.revisions[world.agent_id].data.parameters["agent"]
        agent["tools"] = tools
        preview = await _preview(world)
        (connection,) = [c for c in preview.contents.connections if c.key == "github"]
        results.append(connection.permissions.model_dump())

    assert (
        results[0]
        == results[1]
        == {
            "default": "ask",
            "tools": {"A": "deny", "B": "ask", "C": "allow"},
        }
    )


@pytest.mark.asyncio
async def test_gateway_tools_without_a_composio_integration_are_listed_as_excluded():
    world = await build_world()
    agent = world.workflows.revisions[world.agent_id].data.parameters["agent"]
    agent["tools"] = [
        {
            "type": "gateway_connection",
            "name": "crm",
            "connection": {"provider": "other", "integration": "crm"},
        },
        # A project connection slug never appears in `excluded`.
        {
            "type": "gateway_connection",
            "connection": {"provider": "composio", "slug": "acme-prod-github"},
        },
    ]

    result = await _preview(world)

    tools = [(item.kind, item.name) for item in result.excluded if item.kind == "tool"]
    assert tools == [("tool", "crm"), ("tool", "gateway_connection")]
    assert "acme-prod-github" not in result.model_dump_json()
    assert [c.key for c in result.contents.connections] == ["docs-mcp"]


@pytest.mark.asyncio
@pytest.mark.parametrize("strict", ["deny", "ask"])
async def test_an_explicit_allow_never_loosens_another_connections_default(strict):
    locked = _github_tool({"default": strict, "tools": {}})
    loose = _github_tool({"default": "allow", "tools": {"T": "allow"}})
    for tools in ([locked, loose], [loose, locked]):
        world = await build_world()
        agent = world.workflows.revisions[world.agent_id].data.parameters["agent"]
        agent["tools"] = tools
        preview = await _preview(world)
        (connection,) = [c for c in preview.contents.connections if c.key == "github"]

        assert connection.permissions.model_dump() == {
            "default": strict,
            "tools": {"T": strict},
        }


@pytest.mark.asyncio
async def test_the_cap_keeps_matches_in_path_order_whatever_read_finishes_first():
    world = await build_world()
    agent = world.workflows.revisions[world.agent_id].data.parameters["agent"]
    agent["instructions"]["agents_md"] = ""
    keys = "".join(f"{index} {_AWS_KEY}\n" for index in range(200))
    world.put("a.txt", keys.encode())
    world.put("b.txt", keys.encode())
    # a.txt finishes reading well after b.txt.
    world.exporter._mounts = _OverflowingReads(world.mounts, delay={"a.txt": 0.1})

    result = await _preview(world)

    assert len(result.possible_secrets) == 200
    assert {item.path for item in result.possible_secrets} == {
        "ai.agenta/agents/seo-assistant/files/a.txt"
    }
    assert result.is_scan_incomplete is True


def _policy(default=None, **tools):
    return AgentTemplateExportPermissions(default=default, tools=tools)


@pytest.mark.parametrize(
    "sources, expected",
    [
        # Explicit inherit beside allow stays inherit, in every agent mode.
        ([_policy("inherit"), _policy("allow")], None),
        # A tool saved without a policy is inherit too.
        ([None, _policy("allow")], None),
        ([_policy("inherit"), _policy("ask")], _policy("deny")),
        ([_policy("inherit"), _policy("allow_reads")], _policy("deny")),
        ([_policy("allow"), _policy("allow_reads"), _policy("ask")], _policy("ask")),
        ([None, _policy("allow"), _policy("allow")], None),
        ([_policy("allow"), None, _policy("deny")], _policy("deny")),
        ([None, None], None),
        # No policy (None) is how a merged `inherit` with no named tools is written.
        # Named tools resolve each source: its own entry, else its default.
        (
            [_policy("allow", T="allow"), _policy("inherit")],
            _policy("inherit", T="inherit"),
        ),
        # Default: inherit beside ask cannot hold in every mode, so deny. T: allow
        # beside the other source's ask is explicit only, so ask.
        ([_policy(T="allow"), _policy("ask")], _policy("deny", T="ask")),
        (
            [_policy("allow", T="ask"), _policy("allow"), _policy("allow_reads")],
            _policy("allow_reads", T="ask"),
        ),
        (
            [None, _policy("allow", T="allow"), _policy("allow")],
            _policy("inherit", T="inherit"),
        ),
    ],
)
def test_the_permission_merge_is_the_same_in_every_order_and_mode(sources, expected):
    orders = [sources, list(reversed(sources)), sources[1:] + sources[:1]]

    for order in orders:
        assert _merge_permissions(order) == expected


@pytest.mark.asyncio
async def test_a_tool_saved_without_a_policy_keeps_the_merged_connection_on_inherit():
    no_policy = {
        "type": "gateway_connection",
        "connection": {"provider": "composio", "integration": "github", "slug": "gh"},
    }
    allow = _github_tool({"default": "allow", "tools": {"T": "allow"}})
    for tools in ([no_policy, allow], [allow, no_policy]):
        world = await build_world()
        agent = world.workflows.revisions[world.agent_id].data.parameters["agent"]
        agent["tools"] = tools
        preview = await _preview(world)
        (connection,) = [c for c in preview.contents.connections if c.key == "github"]

        assert connection.permissions.model_dump() == {
            "default": "inherit",
            "tools": {"T": "inherit"},
        }


@pytest.mark.asyncio
async def test_an_invalid_store_response_on_one_file_keeps_the_others():
    world = await build_world()
    world.put("a.md", (_AWS_KEY + "\n").encode())
    world.put("broken.md", b"note\n")
    reads = _OverflowingReads(world.mounts, failing={"broken.md"})
    reads.failing_error = lambda: InvalidResponseError(502, "text/html", "<html/>")
    world.exporter._mounts = reads

    result = await _preview(world)

    assert any(
        item.path == "ai.agenta/agents/seo-assistant/files/a.md"
        for item in result.possible_secrets
    )
    assert result.possible_secrets_note == (
        "Some agent files could not be read for scanning."
    )


@pytest.mark.asyncio
async def test_the_listing_and_read_limit_notes_both_show():
    world = await build_world()
    for index in range(2_100):
        world.put(f"f-{index:05d}.md", b"x")
    world.exporter._mounts = _OverflowingReads(
        world.mounts, overflow={f"f-{index:05d}.md" for index in range(9)}
    )

    result = await _preview(world)

    assert result.contents.is_agent_files_truncated is True
    assert "preview limit was reached" in result.possible_secrets_note
    assert "preview read limit was reached" in result.possible_secrets_note


@pytest.mark.asyncio
async def test_preview_and_export_work_with_the_real_artifact_flags():
    """`fetch_workflow` returns `WorkflowArtifactFlags`, which has no `is_static`."""
    world = await build_world()
    flags = world.workflows.workflows[world.agent_id].flags
    assert type(flags) is WorkflowArtifactFlags
    assert not hasattr(flags, "is_static")

    preview = await _preview(world)
    archive = await _zip(world)

    assert preview.metadata.key == "seo-assistant"
    assert archive.content


@pytest.mark.asyncio
async def test_a_static_revision_is_not_exported():
    world = await build_world()
    world.workflows.revisions[world.agent_id].flags.is_static = True

    with pytest.raises(TemplateExportAgentNotFound):
        await _preview(world)


class _EmptyFolderBarrier:
    """Holds every pre-claim empty check of one folder until `parties` calls made it."""

    def __init__(self, inner, *, suffix, parties):
        self._inner = inner
        self._suffix = suffix
        self._parties = parties
        self._event = asyncio.Event()
        self.arrived = 0
        # (if_none_match_any, outcome) of each write of the contested `plugin.json`.
        self.claims: list[tuple[bool, str]] = []

    def __getattr__(self, name):
        return getattr(self._inner, name)

    async def write_file(self, **kwargs):
        contested = kwargs["path"].endswith(self._suffix + "/plugin.json")
        try:
            written = await self._inner.write_file(**kwargs)
        except MountPreconditionFailed:
            if contested:
                self.claims.append((kwargs.get("if_none_match_any", False), "refused"))
            raise
        if contested:
            self.claims.append((kwargs.get("if_none_match_any", False), "written"))
        return written

    async def list_shallow_entries(self, **kwargs):
        listing = await self._inner.list_shallow_entries(**kwargs)
        if kwargs.get("max_keys") == 1 and kwargs.get("path", "").endswith(
            self._suffix
        ):
            assert not listing.files and not listing.folders
            self.arrived += 1
            if self.arrived >= self._parties:
                self._event.set()
            await asyncio.wait_for(self._event.wait(), timeout=5)
        return listing


@pytest.mark.asyncio
async def test_a_manifest_replaced_after_the_claim_fails_that_attempt():
    world = await build_world()
    mount = await world.session_mount()
    racing = _RacingMounts(world.mounts, world, mount, replace_claim_once=True)
    world.exporter._mounts = racing
    world.suffixes = ["replaced", "kept"]

    result = await _to_dir(world, mount)

    assert result.output_dir == "templates/seo-assistant-kept"
    # The replacement stays as it is: never deleted, never written over, never returned.
    assert world.files(mount, "templates/seo-assistant-replaced/") == {
        "templates/seo-assistant-replaced/plugin.json": b'{"name": "someone-else"}'
    }
    assert racing.deletes == 0


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "error",
    [OSError, lambda: InvalidResponseError(502, "text/html", "<html/>")],
)
async def test_a_storage_error_while_writing_members_answers_a_drive_error(error):
    world = await build_world()
    mount = await world.session_mount()
    world.exporter._mounts = _RacingMounts(
        world.mounts, world, mount, fail_write="/mcp.json", write_error=error
    )

    with pytest.raises(TemplateExportDriveError):
        await _to_dir(world, mount)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "error",
    [
        lambda: InvalidResponseError(502, "text/html", "<html/>"),
        MountStorageUnavailable,
        OSError,
    ],
)
async def test_a_storage_error_on_a_selected_file_answers_a_drive_error(error):
    world = await build_world()
    world.put("guides/tone.md", b"Warm.\n")
    reads = _OverflowingReads(world.mounts, failing={"guides/tone.md"})
    reads.failing_error = error
    world.exporter._mounts = reads
    mount = await world.session_mount()
    selection = AgentTemplateExportSelection(
        include_agent_file_paths=["guides/tone.md"]
    )

    with pytest.raises(TemplateExportDriveError):
        await _zip(world, selection)
    with pytest.raises(TemplateExportDriveError):
        await _to_dir(world, mount, selection=selection)
    # Nothing was claimed in the session drive.
    assert world.files(mount) == {}


@pytest.mark.asyncio
async def test_an_embedded_skill_the_caller_may_not_read_is_left_out():
    world = await build_world()
    access = FakeAccess().deny(ResourceKind.AGENT, BRAND_VOICE_SKILL_ID)

    result = await _preview(world, access)

    assert [s.name for s in result.contents.skills] == ["article-brief"]
    assert ("skill", "brand-voice") in {(i.kind, i.name) for i in result.excluded}
    assert "Write short sentences." not in result.model_dump_json()
    archive = await _zip(world, access=access)
    assert not any("brand-voice" in name for name in _unzip(archive.content))
    with pytest.raises(TemplateExportInvalid):
        await _zip(
            world,
            AgentTemplateExportSelection(include_skill_names=["brand-voice"]),
            access=access,
        )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "policy, expected",
    [
        (
            {
                "permission": "allow",
                "tool_permissions": {"lookup": "allow"},
                "new_tool_permission": "deny",
            },
            {"default": "deny", "tools": {"lookup": "allow"}},
        ),
        # A per-tool table without a new-tool permission falls back to `ask`.
        (
            {"permission": "allow", "tool_permissions": {"lookup": "allow"}},
            {"default": "ask", "tools": {"lookup": "allow"}},
        ),
        ({"permission": "deny"}, {"default": "deny", "tools": {}}),
    ],
)
async def test_an_mcp_server_exports_the_permission_its_unlisted_tools_get(
    policy, expected
):
    world = await build_world()
    agent = world.workflows.revisions[world.agent_id].data.parameters["agent"]
    agent["mcps"][0]["policy"] = policy

    result = await _preview(world)

    (connection,) = [c for c in result.contents.connections if c.key == "docs-mcp"]
    assert connection.permissions.model_dump() == expected


@pytest.mark.asyncio
async def test_skill_file_paths_are_normalized_for_preview_and_export():
    world = await build_world()
    agent = world.workflows.revisions[world.agent_id].data.parameters["agent"]
    agent["skills"][0]["files"] = [
        {"path": "./references/outline.md", "content": "1. Intro\n"}
    ]

    result = await _preview(world)
    archive = await _zip(world)

    assert "article-brief" in [s.name for s in result.contents.skills]
    assert "skills/article-brief/references/outline.md" in _unzip(archive.content)


@pytest.mark.asyncio
async def test_a_skill_whose_files_collide_after_normalizing_is_left_out():
    world = await build_world()
    agent = world.workflows.revisions[world.agent_id].data.parameters["agent"]
    agent["skills"][0]["files"] = [
        {"path": "./a.md", "content": "one\n"},
        {"path": "a.md", "content": "two\n"},
    ]

    result = await _preview(world)

    assert "article-brief" not in [s.name for s in result.contents.skills]
    assert ("skill", "article-brief") in {(i.kind, i.name) for i in result.excluded}


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "tool_filter",
    [
        {"mode": "include", "names": ["lookup"]},
        {"mode": "exclude", "names": ["delete"]},
    ],
)
async def test_an_mcp_server_with_a_tool_filter_is_excluded(tool_filter):
    world = await build_world()
    agent = world.workflows.revisions[world.agent_id].data.parameters["agent"]
    agent["mcps"][0]["policy"] = {"permission": "allow", "tools": tool_filter}

    result = await _preview(world)
    archive = await _zip(world)

    excluded = {(item.kind, item.name): item.reason for item in result.excluded}
    assert excluded[("mcp_server", "docs-mcp")] == (
        "Endpoint restricts allowed tools with a filter that template export cannot "
        "represent."
    )
    assert ("connection", "docs-mcp") in excluded
    assert result.contents.mcp_servers == []
    assert "docs-mcp" not in [c.key for c in result.contents.connections]
    assert "mcp.json" not in _unzip(archive.content)


@pytest.mark.asyncio
async def test_an_mcp_server_without_a_tool_filter_stays_portable():
    world = await build_world()
    agent = world.workflows.revisions[world.agent_id].data.parameters["agent"]
    agent["mcps"][0]["policy"] = {"permission": "ask", "tools": {"mode": "all"}}

    result = await _preview(world)

    assert [s.name for s in result.contents.mcp_servers] == ["docs-mcp"]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "url",
    ["https://@docs.example.com/mcp", "https://:@docs.example.com/mcp"],
)
async def test_an_mcp_url_with_empty_userinfo_is_not_portable(url):
    world = await build_world()
    agent = world.workflows.revisions[world.agent_id].data.parameters["agent"]
    agent["mcps"][0]["connection"]["url"] = url

    result = await _preview(world)

    assert result.contents.mcp_servers == []
    assert ("mcp_server", "docs-mcp") in {(i.kind, i.name) for i in result.excluded}


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "paths",
    [
        ["references/A.md", "references/a.md"],
        ["references", "references/a.md"],
    ],
)
async def test_skill_paths_that_collide_for_the_package_writer_are_excluded(paths):
    world = await build_world()
    agent = world.workflows.revisions[world.agent_id].data.parameters["agent"]
    agent["skills"][0]["files"] = [{"path": p, "content": "x\n"} for p in paths]

    result = await _preview(world)
    archive = await _zip(world)

    assert "article-brief" not in [s.name for s in result.contents.skills]
    assert ("skill", "article-brief") in {(i.kind, i.name) for i in result.excluded}
    assert not any(
        n.startswith("skills/article-brief/") for n in _unzip(archive.content)
    )


@pytest.mark.asyncio
async def test_a_home_drive_that_cannot_be_listed_keeps_the_preview():
    world = await build_world()
    inner = world.mounts

    class _Unlistable:
        def __getattr__(self, name):
            return getattr(inner, name)

        async def list_tree_bounded(self, **kwargs):
            raise InvalidResponseError(502, "text/html", "<html/>")

    world.exporter._mounts = _Unlistable()

    result = await _preview(world)

    assert result.contents.agent_files == []
    assert result.contents.skills
    assert result.is_scan_incomplete is True
    assert result.possible_secrets_note.startswith(
        "Some agent files could not be read for scanning."
    )
