import {LoadErrorRow} from "@agenta/ui/composed"
import {HardDrivesIcon} from "@phosphor-icons/react"

import {
    McpServerNames,
    McpServersSectionBody,
    type McpServersSectionBodyProps,
} from "../McpServersSectionBody"

import type {AgentTemplateT, ModelHarness, SectionResult} from "./types"

export interface AgentMcpSectionParams {
    t: AgentTemplateT
    hasMcp: boolean
    /** The harness catalog did not load, so it is not known if the harness takes servers. */
    catalogFailure: ModelHarness["catalogFailure"]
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
    catalogFailure,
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
    const base = {
        key: "mcp" as const,
        icon: <HardDrivesIcon />,
        title: fieldTitle("mcps", t("entityUi.agentTemplate.mcpServers")),
    }
    if (catalogFailure) {
        const text = t("entityUi.agentTemplate.couldNotLoadMcpServers")
        return {
            ...base,
            phoneSummary: text,
            content: <LoadErrorRow text={text} {...catalogFailure} />,
        }
    }
    return {
        ...base,
        phoneSummary: mcpServers.length ? <McpServerNames items={mcpServers} /> : undefined,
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
