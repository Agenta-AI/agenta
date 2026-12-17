"""The ``create-template`` built-in skill: what it must teach, and its bundled format reference.

The reference is also held to the API's real parser by a drift test on the API side
(``api/oss/tests/pytest/unit/agent_templates/test_create_template_reference.py``), because the
SDK cannot import the API. The checks here are the ones the SDK can make on its own.
"""

from __future__ import annotations

from agenta.sdk.agents.adapters.agenta_builtins import (
    CREATE_TEMPLATE_SKILL,
    CREATE_TEMPLATE_SLUG,
)
from agenta.sdk.agents.platform import PLATFORM_OPS
from agenta.sdk.agents.skills import SkillFile

_REFERENCE_PATH = "references/package-format.md"
_MARKETPLACE_PATH = "references/marketplace.md"


def _reference(path: str = _REFERENCE_PATH) -> str:
    for bundled in CREATE_TEMPLATE_SKILL.files:
        if bundled.path == path:
            return bundled.content
    raise AssertionError(f"{path!r} is not bundled with create-template")


def test_skill_identity():
    assert CREATE_TEMPLATE_SLUG == "__ag__create_template"
    assert CREATE_TEMPLATE_SKILL.name == "create-template"
    assert "Save as template" in CREATE_TEMPLATE_SKILL.description


def test_bundled_file_paths_revalidate_and_ride_the_wire():
    for bundled in CREATE_TEMPLATE_SKILL.files:
        SkillFile(path=bundled.path, content=bundled.content)
    wire_paths = {entry["path"] for entry in CREATE_TEMPLATE_SKILL.to_wire()["files"]}
    for path in (_REFERENCE_PATH, _MARKETPLACE_PATH):
        assert path in wire_paths
        assert path in CREATE_TEMPLATE_SKILL.body


def test_every_tool_the_skill_names_exists():
    body = CREATE_TEMPLATE_SKILL.body
    for op in ("export_agent_package", "validate_template"):
        assert f"`{op}`" in body
        assert op in PLATFORM_OPS
    # A static client tool, embedded in the build kit beside the platform ops.
    assert "`request_input`" in body


def test_skill_exports_first_and_never_writes_the_package_by_hand():
    body = _flat(CREATE_TEMPLATE_SKILL.body)
    assert "Call `export_agent_package` without `agent`, so it exports you." in body
    assert "Never write the package files yourself." in body
    assert "Edit the files in `output_dir` only" in body
    # The old flow read the configuration and triggers itself; the export does that now.
    for op in ("read_config", "list_schedules", "list_subscriptions"):
        assert f"`{op}`" not in body


def test_skill_validates_the_zip_and_never_delivers_an_invalid_one():
    body = CREATE_TEMPLATE_SKILL.body
    assert "python3 -m zipfile -c" in body
    assert "Zip the package contents, not the folder" in body
    assert "fix each issue as its `next_step` says" in body
    assert "never offer the zip, while its last validation is invalid" in body
    for delivered in ("zip's path", "`version`", "`digest`"):
        assert delivered in body


def test_skill_is_recipient_aware():
    body = CREATE_TEMPLATE_SKILL.body
    assert "general" in body and "team-specific" in body
    assert "company-specific content you are unsure about" in body
    # Memory is kept by default; the skill must not strip the whole section.
    assert "Do not drop the whole section." in body
    # No mandatory full-package privacy review.
    assert "Do not ask the person to review the whole package." in body


def _flat(text: str) -> str:
    return " ".join(text.split())


def test_recipient_form_asks_only_about_audience_and_context():
    body = _flat(CREATE_TEMPLATE_SKILL.body)
    # A credential-looking field makes the shared secret guard refuse the whole form (QA F2),
    # so the form must never carry connection details; they belong in SETUP.md.
    assert "The form asks only about audience and context." in body
    assert (
        "Never add a field for a connection URL, endpoint, key, token or credential"
        in body
    )
    assert "Connections and MCP servers go into SETUP.md" in body


def test_excluded_parts_become_setup_steps():
    body = _flat(CREATE_TEMPLATE_SKILL.body)
    # An MCP server whose URL carries a credential is excluded by the export (QA F3); it must
    # still reach the recipient, as a manual step, and never be dropped.
    assert "`excluded` lists what the package could not carry" in body
    assert "Never drop one silently: name each in SETUP.md as a manual step." in body
    assert "Remove each value that `possible_secrets` lists" in body
    setup = body[body.index("## SETUP.md") :]
    assert "MCP servers to add" in setup
    assert '"add this MCP server in Tools"' in setup


def test_skill_excludes_credentials_and_project_bindings():
    body = CREATE_TEMPLATE_SKILL.body
    for excluded in (
        "credentials",
        "secret values",
        "connection slug",
        "vault reference",
    ):
        assert excluded in body
    assert "requirement that the recipient meets with their own account" in body


def test_setup_guidance_covers_every_required_topic():
    body = CREATE_TEMPLATE_SKILL.body
    setup = body[body.index("## SETUP.md") :]
    for topic in (
        "purpose",
        "prerequisites",
        "accounts to connect",
        "inputs the recipient supplies",
        "company choices",
        "suggested automations",
        "inactive",
        "first-use check",
    ):
        assert topic in setup, topic


def test_reference_names_the_parser_contract():
    reference = _reference()
    # The fields and rules the single-agent parser enforces (api/oss/src/core/agent_templates).
    for required in (
        "`schema_version`",
        "`entry`",
        "`agents`",
        "`instructions`",
        "`setup`",
        "`skills`",
        "`connections`",
        "`automations`",
        "`workspace`",
        "`inputs_fields`",
        "`setup_notes`",
        "./ai.agenta/agents.json",
        "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
        "streamable-http",
        "no `subagents` key",
        "At most 256 files, 1 MiB per file, 4 MiB in total, 12 path segments",
        "no symbolic links, and no executable files",
    ):
        assert required in reference, required


def test_marketplace_step_applies_only_when_asked():
    body = _flat(CREATE_TEMPLATE_SKILL.body)
    assert (
        "Only when the person asked to submit the template to the Agenta marketplace: read "
        "`references/marketplace.md`" in body
    )
    assert "marketplace" in CREATE_TEMPLATE_SKILL.description


def test_marketplace_reference_opens_the_pr_itself():
    reference = _flat(_reference(_MARKETPLACE_PATH))
    # GitHub access goes through request_secret, never through the chat.
    assert "`gh auth status`" in reference
    assert '`request_secret` with `env_var: "GITHUB_TOKEN"`' in reference
    assert "Never ask them to paste a token in the chat." in reference
    # A shallow fork clone in /tmp; a blobless clone makes every read a network fetch.
    assert "gh repo fork Agenta-AI/agenta --clone -- --depth 1" in reference
    assert "Never clone with `--filter=blob:none`" in reference
    # The catalog layout the marketplace CI validates.
    for part in (
        "api/oss/src/resources/agent_templates/",
        "packages/<key>/<version>/",
        "`catalog.json`",
        "authors/<id>.json",
        "pick a new key",
        "marketplace validate --base-ref upstream/main",
        "marketplace website",
        "`check template catalog`",
    ):
        assert part in reference, part
    assert "gh pr create --repo Agenta-AI/agenta --base main" in reference
    assert "the head repository, the commit and the package path" in reference
    assert "Reply with the PR URL." in reference
    assert "CLA" in reference
