"""The web's list of skills we ship keeps up with the skills the platform serves.

``SHIPPED_SKILL_NAMES`` in ``web/packages/agenta-shared/src/shippedSkills.ts`` is kept by hand. The
chat reads it to leave our own skills out of a run's steps. A skill the list lacks would show there
as one the user added. This test fails first.
"""

import re
from pathlib import Path

from agenta.sdk.agents.adapters import agenta_builtins
from agenta.sdk.agents.skills import SkillTemplate

from oss.src.core.workflows import builder_agent

_SHIPPED_SKILLS_FILE = (
    Path(__file__).resolve().parents[6]
    / "web/packages/agenta-shared/src/shippedSkills.ts"
)


def test_every_platform_skill_is_in_the_web_shipped_skill_list():
    source = _SHIPPED_SKILLS_FILE.read_text(encoding="utf-8")
    listed = set(re.findall(r'^    "([a-z-]+)",$', source, re.MULTILINE))
    served = {
        value.name
        for module in (agenta_builtins, builder_agent)
        for value in vars(module).values()
        if isinstance(value, SkillTemplate)
    }
    assert served, "no platform skill found"
    missing = sorted(served - listed)
    assert not missing, f"add these skills to {_SHIPPED_SKILLS_FILE.name}: {missing}"
    assert builder_agent.BUILDER_LEARNING_DRIVE_SLUG in source
