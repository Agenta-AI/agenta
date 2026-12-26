import {Fragment} from "react"

import {PlugsIcon} from "@phosphor-icons/react"

import {distinctIntegrationRows, type IntegrationRow} from "../../toolUtils"
import {IntegrationName, IntegrationRows, type IntegrationRowsProps} from "../IntegrationRows"
import {describeTool} from "../itemDescriptors"

import type {AgentTemplateT, SectionResult} from "./types"

export interface IntegrationsSectionParams {
    t: AgentTemplateT
    hasTools: boolean
    disabled?: boolean
    /** Opens "Add integration". Undefined when the host wires no gateway tools. */
    openAddIntegration: (() => void) | undefined
    tools: unknown[]
    integrationRows: IntegrationRow[]
    /** Function and built-in tools, by their place in `tools`. */
    otherTools: readonly number[]
    toolStatusFor: IntegrationRowsProps["statusFor"]
    gatewayToolsEnabled: boolean
    openIntegrationRow: (row: IntegrationRow) => void
    /** Opens a function or built-in tool. */
    openToolItem: IntegrationRowsProps["onOpenTool"]
    /** Asks before anything is removed. */
    askRemoveIntegration: (row: IntegrationRow) => void
}

/** Connected apps and the agent's other tools. Shares the `tools` list with Subagents. */
export const integrationsSection = ({
    t,
    hasTools,
    disabled = false,
    openAddIntegration,
    tools,
    integrationRows,
    otherTools,
    toolStatusFor,
    gatewayToolsEnabled,
    openIntegrationRow,
    openToolItem,
    askRemoveIntegration,
}: IntegrationsSectionParams): SectionResult => {
    const empty = integrationRows.length + otherTools.length === 0
    const onAdd = disabled ? undefined : openAddIntegration
    if (!hasTools || (empty && !openAddIntegration)) return false
    return {
        key: "tools",
        icon: <PlugsIcon />,
        title: t("entityUi.agentTemplate.integrations"),
        phoneSummary: empty ? undefined : (
            <Names
                rows={distinctIntegrationRows(integrationRows)}
                toolNames={otherTools.map((index) => describeTool(tools[index]).name)}
            />
        ),
        add: onAdd && {
            kind: "action",
            label: t("entityUi.agentTemplate.addIntegration"),
            onSelect: onAdd,
        },
        content: (
            <IntegrationRows
                tools={tools}
                integrationRows={integrationRows}
                otherTools={otherTools}
                disabled={disabled}
                statusFor={toolStatusFor}
                onOpenIntegration={gatewayToolsEnabled ? openIntegrationRow : undefined}
                onRemoveIntegration={askRemoveIntegration}
                onOpenTool={openToolItem}
            />
        ),
    }
}

const Names = ({rows, toolNames}: {rows: IntegrationRow[]; toolNames: string[]}) => (
    <>
        {rows.map((row, index) => (
            <Fragment key={row.integration}>
                {index > 0 ? ", " : null}
                <IntegrationName slug={row.integration} />
            </Fragment>
        ))}
        {rows.length > 0 && toolNames.length > 0 ? ", " : null}
        {toolNames.join(", ")}
    </>
)
