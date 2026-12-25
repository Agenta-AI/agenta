import {HardDrivesIcon} from "@phosphor-icons/react"

import {McpServersSectionBody, type McpServersSectionBodyProps} from "../McpServersSectionBody"

import type {AgentTemplateT, SectionResult} from "./types"

export interface AgentMcpSectionParams {
    t: AgentTemplateT
    hasMcp: boolean
    fieldTitle: (field: string, fallback: string) => string
    disabled?: boolean
    mcpServers: unknown[]
    /** Opens "Add MCP server". Undefined when the host has no view target. */
    openAddMcpServer: (() => void) | undefined
    openMcpServer: McpServersSectionBodyProps["openServer"]
    openRepair: McpServersSectionBodyProps["openRepair"]
    removeMcpServer: McpServersSectionBodyProps["removeServer"]
    removeMcpServerAt: McpServersSectionBodyProps["removeServerAt"]
    mcpStatusFor: McpServersSectionBodyProps["statusFor"]
}

/** The agent's MCP servers (`mcps`). Named apart from the Settings `McpServersSection`. */
export const agentMcpSection = ({
    t,
    hasMcp,
    fieldTitle,
    disabled = false,
    mcpServers,
    openAddMcpServer,
    openMcpServer,
    openRepair,
    removeMcpServer,
    removeMcpServerAt,
    mcpStatusFor,
}: AgentMcpSectionParams): SectionResult => {
    const onAdd = disabled ? undefined : openAddMcpServer
    if (!hasMcp || (mcpServers.length === 0 && !openAddMcpServer)) return false
    return {
        key: "mcp",
        icon: <HardDrivesIcon />,
        title: fieldTitle("mcps", t("entityUi.agentTemplate.mcpServers")),
        phoneSummary: mcpServers.flatMap(nameOf).join(", ") || undefined,
        add: onAdd && {
            kind: "action",
            label: t("entityUi.agentTemplate.addMcpServer"),
            onSelect: onAdd,
        },
        content: (
            <McpServersSectionBody
                items={mcpServers}
                disabled={disabled}
                openServer={openMcpServer}
                openRepair={openRepair}
                removeServer={removeMcpServer}
                removeServerAt={removeMcpServerAt}
                statusFor={mcpStatusFor}
            />
        ),
    }
}

const nameOf = (item: unknown): string[] =>
    item && typeof item === "object" && "name" in item && typeof item.name === "string" && item.name
        ? [item.name]
        : []
