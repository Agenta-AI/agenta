"""The api, SDK and services projects require one exact litellm, the reviewed one.

The SDK's provider settings checks were reviewed against one litellm release
(agenta.sdk.litellm.literals.REVIEWED_LITELLM). A version range, a lock that names
another release, or an image that downloads litellm's model data at start would each
run code or data that nobody reviewed.
"""

import re
import tomllib
from importlib.metadata import version
from pathlib import Path

import pytest

from agenta.sdk.litellm import literals

REPO = Path(__file__).resolve().parents[5]
PROJECTS = ("api", "sdks/python", "services")
DOCKERFILES = (
    "api/docker/Dockerfile.gh",
    "api/docker/Dockerfile.dev",
    "services/docker/Dockerfile.gh",
    "services/docker/Dockerfile.dev",
)
EXAMPLE_REQUIREMENTS = (
    "examples/python/RAG_QA_chatbot/pyproject.toml",
    "examples/python/custom_workflows/rag-docs-qa/requirements.in",
)


def _litellm_requirement(project: str) -> str:
    pyproject = tomllib.loads((REPO / project / "pyproject.toml").read_text())
    (requirement,) = [
        dependency
        for dependency in pyproject["project"]["dependencies"]
        if re.match(r"litellm\b", dependency)
    ]
    return requirement


def _final_stage(dockerfile: str) -> list[str]:
    """The instruction lines of the last build stage, without comments."""
    lines = (REPO / dockerfile).read_text().splitlines()
    last_from = max(i for i, line in enumerate(lines) if line.startswith("FROM "))
    return [line for line in lines[last_from:] if not line.lstrip().startswith("#")]


def _locked_litellm(project: str) -> dict:
    lock = tomllib.loads((REPO / project / "uv.lock").read_text())
    (package,) = [p for p in lock["package"] if p["name"] == "litellm"]
    return package


def test_the_installed_litellm_is_the_reviewed_one():
    assert literals.litellm_fingerprint() == literals.REVIEWED_LITELLM


@pytest.mark.parametrize("project", PROJECTS)
def test_each_project_requires_exactly_the_installed_litellm(project):
    requirement = _litellm_requirement(project)

    assert re.fullmatch(r"litellm(\[[\w,]+\])?==([\w.]+)", requirement), requirement
    assert requirement.endswith(f"=={version('litellm')}")


@pytest.mark.parametrize("path", EXAMPLE_REQUIREMENTS)
def test_each_example_requires_exactly_the_installed_litellm(path):
    text = (REPO / path).read_text()

    assert re.findall(r"(?<![\w-])litellm\b[^\s\"]*", text) == [
        f"litellm=={version('litellm')}"
    ]


@pytest.mark.parametrize("project", PROJECTS)
def test_each_lock_holds_the_same_litellm_artifacts(project):
    reference = _locked_litellm("api")
    package = _locked_litellm(project)

    assert package["version"] == version("litellm")
    assert package["sdist"] == reference["sdist"]
    assert package["wheels"] == reference["wheels"]


@pytest.mark.parametrize("dockerfile", DOCKERFILES)
def test_each_image_keeps_litellm_offline(dockerfile):
    # Offline mode makes litellm use the model prices, provider lists and beta header rules
    # bundled in the pinned release instead of downloading them at start.
    settings = re.findall(
        r"\bLITELLM_OFFLINE_MODE=(\S+)", "\n".join(_final_stage(dockerfile))
    )

    assert settings == ["True"]


@pytest.mark.parametrize("dockerfile", DOCKERFILES)
def test_a_failed_locked_install_fails_the_image_build(dockerfile):
    # A chain that ends in "; true" or "|| true" after `uv sync --locked` would turn a lock
    # mismatch into a successful build step.
    text = (REPO / dockerfile).read_text()

    assert "uv sync --locked" in text
    assert not re.search(r"(;|\|\|)\s*(true|exit 0)\s*\\?\s*$", text, re.M)
