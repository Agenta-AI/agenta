"""The configuration a new agent starts from, built on the server for ``create_agent``.

The web "New agent" path (``createEphemeralAppFromTemplate`` in
``web/packages/agenta-entities/src/workflow/state/appUtils.ts``) reads the catalog template with
key ``agent`` from ``GET /workflows/catalog/templates/``. This builder reads the same template
through the same function the endpoint serves, so an agent another agent creates starts where a
person's would.

Two steps differ from the browser, because a tool call has no person to ask. The person's
last-used or connected model replaces the template's there; here the creating agent's own model
and harness replace it (``with_caller_model``), because the template's model is a default nobody
chose and a project without that provider's key cannot run it. The creating agent can still set
``llm`` in the same call. A template sandbox the deployment does not
enable is replaced: the browser takes the first enabled provider (``ensureEnabledSandbox``), and
this takes the deployment's default provider, the one a run without a sandbox kind gets.
"""

import re
from copy import deepcopy
from typing import Any, Dict, List, Optional

from oss.src.resources.workflows.catalog import get_workflow_catalog_template
from oss.src.utils.env import env

NEW_AGENT_TEMPLATE_KEY = "agent"


def new_agent_revision_data() -> Dict[str, Any]:
    """``{uri, parameters, schemas}`` for a new agent's first revision."""
    template = get_workflow_catalog_template(
        template_key=NEW_AGENT_TEMPLATE_KEY,
        is_application=True,
    )
    if template is None or template.data is None:
        raise LookupError("The catalog has no agent template.")

    data = template.data.model_dump(mode="json", exclude_none=True)
    parameters = dict(data.get("parameters") or {})
    agent = parameters.get("agent") if isinstance(parameters.get("agent"), dict) else {}
    sandbox = agent.get("sandbox") if isinstance(agent.get("sandbox"), dict) else {}
    # An unset kind runs as `local`.
    kind = sandbox.get("kind") if isinstance(sandbox.get("kind"), str) else "local"
    if kind not in env.runner.enabled_sandbox_providers:
        agent = {
            **agent,
            "sandbox": {**sandbox, "kind": env.runner.default_sandbox_provider},
        }
    parameters["agent"] = agent
    return {
        "uri": data.get("uri"),
        "parameters": parameters,
        "schemas": data.get("schemas"),
    }


def new_agent_slug(name: str) -> str:
    """The web's slug rule (`generateSlug`). The create adds a suffix from the agent's id, so
    two agents may share a name. Leading underscores are dropped, so a name never makes a
    slug with the reserved `__ag__` prefix."""
    slug = re.sub(r"[^a-z0-9_.\-\s]", "", name.lower().strip())
    slug = re.sub(r"-+", "-", re.sub(r"\s+", "-", slug)).strip("-.").lstrip("_")
    return slug or "agent"


_MODEL_FIELDS = ("llm", "harness")


def operations_set_model(operations: Optional[List[Any]]) -> bool:
    """Whether ``operations`` write the new agent's model or harness (or the whole agent). The
    creating agent's model then stays out: its harness may not reach the chosen model."""
    for operation in operations or []:
        target = operation.get("target") if isinstance(operation, dict) else None
        if not isinstance(target, list) or target[:2] != ["parameters", "agent"]:
            continue
        if len(target) == 2 or target[2] in _MODEL_FIELDS:
            return True
    return False


def with_caller_model(
    data: Dict[str, Any], caller_agent: Optional[Dict[str, Any]]
) -> Dict[str, Any]:
    """``data`` with the model and the harness kind of ``caller_agent`` (the creating agent's
    ``parameters.agent``), when that agent names a model. A model id belongs to a harness, so
    both move together. Unchanged when the creating agent names no model."""
    llm = caller_agent.get("llm") if isinstance(caller_agent, dict) else None
    if not isinstance(llm, dict) or not llm.get("model"):
        return data
    parameters = dict(data.get("parameters") or {})
    agent = dict(parameters.get("agent") or {})
    agent["llm"] = deepcopy(llm)
    harness = caller_agent.get("harness")
    kind = harness.get("kind") if isinstance(harness, dict) else None
    if isinstance(kind, str) and kind:
        current = agent.get("harness") if isinstance(agent.get("harness"), dict) else {}
        agent["harness"] = {**current, "kind": kind}
    parameters["agent"] = agent
    return {**data, "parameters": parameters}
