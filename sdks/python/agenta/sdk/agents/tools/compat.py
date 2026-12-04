"""Compatibility conversion for legacy playground and persisted tool shapes."""

from __future__ import annotations

from typing import Any, Literal, Optional, Sequence

from pydantic import BaseModel, ConfigDict, Field

from ..config_errors import ConfigIssue
from .errors import ToolConfigurationError
from .models import (
    AgentaToolsConfig,
    BuiltinToolConfig,
    ClientToolConfig,
    CodeToolConfig,
    GatewayConnectionToolConfig,
    GatewayToolConfig,
    PlatformToolConfig,
    ReferenceToolConfig,
    ToolConfig,
)
from .parsing import parse_tool_config


class ToolConfigDiagnostic(BaseModel):
    model_config = ConfigDict(frozen=True)

    index: int
    message: str
    # Where inside the entry, when the parser located the problem.
    issues: tuple[ConfigIssue, ...] = ()


class ToolConfigParseResult(BaseModel):
    model_config = ConfigDict(frozen=True)

    tool_configs: list[ToolConfig] = Field(default_factory=list)
    diagnostics: list[ToolConfigDiagnostic] = Field(default_factory=list)


def _parse_gateway_slug(slug: Any) -> Optional[dict[str, Any]]:
    if not isinstance(slug, str):
        return None
    parts = slug.replace("__", ".").split(".")
    if len(parts) != 5 or parts[0] != "tools":
        return None
    return {
        "type": "gateway",
        "provider": parts[1],
        "integration": parts[2],
        "action": parts[3],
        "connection": parts[4],
    }


def _copy_tool_metadata(
    source: dict[str, Any], target: dict[str, Any]
) -> dict[str, Any]:
    result = dict(target)
    if isinstance(source.get("render"), dict):
        result["render"] = dict(source["render"])
    if "permission" in source:
        result["permission"] = source["permission"]
    return result


def _action_key_from_provider_action(
    provider_action: Any, integration: Any
) -> Optional[str]:
    """The catalog tool key a legacy ``provider_action`` names, or ``None``.

    ``provider_action`` holds the PROVIDER action id, which carries the integration as a
    prefix (``GITHUB_GET_AN_ISSUE``). The ``action`` field holds the catalog key, which does
    not (``GET_AN_ISSUE``), and the backend resolves a legacy reference by that key alone.
    Copying the id across verbatim would name a tool no catalog carries, so strip the prefix
    exactly as the catalog does when it derives the key.

    "Exactly" includes the case rule. The catalog upper-cases the INTEGRATION to build the
    prefix and then matches the raw provider id against it, so a lower-case prefix on the id
    is not a prefix at all and stays part of the key. Matching case-insensitively here would
    strip a prefix the catalog keeps, and turn a key that was already correct into one no
    catalog holds.
    """
    if not isinstance(provider_action, str) or not provider_action:
        return None
    if isinstance(integration, str) and integration:
        prefix = f"{integration.upper()}_"
        if provider_action.startswith(prefix):
            return provider_action[len(prefix) :]
    return provider_action


def coerce_tool_config(value: Any) -> ToolConfig:
    """Convert one supported legacy shape into canonical tool configuration."""
    if isinstance(
        value,
        (
            BuiltinToolConfig,
            GatewayToolConfig,
            GatewayConnectionToolConfig,
            CodeToolConfig,
            ClientToolConfig,
            ReferenceToolConfig,
            PlatformToolConfig,
            AgentaToolsConfig,
        ),
    ):
        return value
    if isinstance(value, str):
        return BuiltinToolConfig(name=value)
    if not isinstance(value, dict):
        raise ToolConfigurationError(
            "Tool configuration must be a string or mapping",
            value=value,
        )

    data = dict(value)
    if data.get("type") == "composio":
        data["type"] = "gateway"
        data.setdefault("provider", "composio")

    # Pre-2026-08-27 ``gateway`` entries spelled the action ``provider_action``, the field
    # name the discovery response uses. No migration ever rewrote them, so translate on
    # read. The key is dropped either way: the arm forbids extras, so leaving it beside a
    # canonical ``action`` would refuse the entry for the field it no longer needs.
    if data.get("type") == "gateway":
        provider_action = data.pop("provider_action", None)
        if not data.get("action"):
            action = _action_key_from_provider_action(
                provider_action, data.get("integration")
            )
            if action:
                data["action"] = action

    if "type" in data and not isinstance(data["type"], str):
        raise ToolConfigurationError(
            "Unsupported tool configuration shape", value=value
        )

    if data.get("type") in {
        "builtin",
        "gateway",
        "gateway_connection",
        "code",
        "client",
        "reference",
        "platform",
        "agenta_tools",
    }:
        return parse_tool_config(data)

    function = data.get("function") if isinstance(data.get("function"), dict) else {}
    gateway = _parse_gateway_slug(function.get("name") or data.get("name"))
    if gateway:
        return parse_tool_config(_copy_tool_metadata(data, gateway))

    if isinstance(data.get("name"), str) and "type" not in data:
        return BuiltinToolConfig(name=data["name"])

    raise ToolConfigurationError("Unsupported tool configuration shape", value=value)


# Tool types a revision holds at most one entry of. Such an entry has no name: its type is
# its identity, which is also how the change-set engine keys it in the `tools` list.
# `agenta_tools`: two maps would need a rule to combine them, and an empty one would stop
# meaning "off".
SINGLE_ENTRY_TOOL_TYPES = frozenset({"agenta_tools"})


def _check_list_rules(
    tool_config: ToolConfig,
    seen_singles: set[str],
    seen_connections: dict[tuple[str, str], list[GatewayConnectionToolConfig]],
) -> None:
    kind = getattr(tool_config, "type", None)
    if kind in SINGLE_ENTRY_TOOL_TYPES:
        if kind in seen_singles:
            raise ToolConfigurationError(
                f"Duplicate {kind} entry: an agent revision holds at most one"
            )
        seen_singles.add(kind)
        return
    if isinstance(tool_config, GatewayConnectionToolConfig):
        _check_gateway_connection_entry(tool_config, seen_connections)


def _check_gateway_connection_entry(
    tool_config: GatewayConnectionToolConfig,
    seen: dict[tuple[str, str], list[GatewayConnectionToolConfig]],
) -> None:
    """Several entries of one integration are accounts, each with its own name and connection.

    ``TOOL_CONFIG_ADAPTER`` cannot enforce it: that adapter validates one entry at a time and
    never sees the list. Each rule is checked as an entry joins the ones before it, so an entry
    that breaks a rule is the one reported.
    """
    connection = tool_config.connection
    key = (connection.provider, connection.integration)
    earlier = seen.setdefault(key, [])
    where = f"provider '{key[0]}' and integration '{key[1]}'"
    if earlier:
        if tool_config.account is None or any(e.account is None for e in earlier):
            raise ToolConfigurationError(
                f"Several gateway connection entries for {where}: every entry of an "
                "integration with several entries needs an `account`. To add an account "
                "beside an entry without one, remove that entry and add it again with "
                "its own `account`"
            )
        if any(e.account == tool_config.account for e in earlier):
            raise ToolConfigurationError(
                f"Duplicate account '{tool_config.account}' for {where}: each entry of "
                "an integration needs its own `account`"
            )
        if connection.slug is not None and any(
            e.connection.slug == connection.slug for e in earlier
        ):
            raise ToolConfigurationError(
                f"Duplicate connection '{connection.slug}' for {where}: each account "
                "needs its own connection"
            )
        if connection.account_source == "user" and any(
            e.connection.account_source == "user" for e in earlier
        ):
            raise ToolConfigurationError(
                f"Several 'user' gateway connection entries for {where}: an integration "
                "holds at most one"
            )
    earlier.append(tool_config)


def coerce_tool_configs(
    values: Optional[Sequence[Any]],
    *,
    on_error: Literal["raise", "collect"] = "raise",
) -> ToolConfigParseResult:
    """Convert legacy values, either raising or returning structured diagnostics.

    It is also the one entry point that sees a whole revision's list, so a rule that spans
    entries is enforced here: see :func:`_check_list_rules`.
    """
    if on_error not in {"raise", "collect"}:
        raise ValueError("on_error must be 'raise' or 'collect'")

    tool_configs: list[ToolConfig] = []
    diagnostics: list[ToolConfigDiagnostic] = []
    seen_singles: set[str] = set()
    seen_connections: dict[tuple[str, str], list[GatewayConnectionToolConfig]] = {}
    for index, value in enumerate(values or []):
        if value is None:
            error = ToolConfigurationError(
                "Tool configuration cannot be null",
                index=index,
                value=value,
            )
        else:
            try:
                tool_config = coerce_tool_config(value)
                _check_list_rules(tool_config, seen_singles, seen_connections)
                tool_configs.append(tool_config)
                continue
            except ToolConfigurationError as exc:
                error = ToolConfigurationError(
                    str(exc),
                    index=index,
                    value=value,
                    issues=exc.issues,
                )

        if on_error == "raise":
            raise error
        diagnostics.append(
            ToolConfigDiagnostic(index=index, message=str(error), issues=error.issues)
        )

    return ToolConfigParseResult(
        tool_configs=tool_configs,
        diagnostics=diagnostics,
    )
