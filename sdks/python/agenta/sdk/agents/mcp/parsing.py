"""Strict parsing of MCP server configuration."""

from __future__ import annotations

from typing import Any, Mapping, Sequence

from pydantic import ValidationError

from ..config_errors import config_issues
from .errors import MCPConfigurationError
from .models import MCPServerConfig


def parse_mcp_server_config(
    value: MCPServerConfig | Mapping[str, Any],
) -> MCPServerConfig:
    try:
        return MCPServerConfig.model_validate(value)
    except ValidationError as exc:
        error = MCPConfigurationError(
            "Invalid MCP server configuration: "
            f"{exc.errors(include_url=False, include_input=False)}",
            value=value,
            issues=config_issues(exc),
        )
    # A validation error quotes the entry, which can hold header values. Raised outside
    # the handler, so the error has it neither as its cause nor as its context.
    raise error from None


def parse_mcp_server_configs(
    values: Sequence[MCPServerConfig | Mapping[str, Any]],
) -> list[MCPServerConfig]:
    parsed: list[MCPServerConfig] = []
    for index, value in enumerate(values):
        try:
            parsed.append(parse_mcp_server_config(value))
            continue
        except MCPConfigurationError as exc:
            error = MCPConfigurationError(
                str(exc),
                index=index,
                value=value,
                issues=exc.issues,
            )
        raise error from None
    return parsed
