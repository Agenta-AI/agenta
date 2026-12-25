/** The rows of the MCP servers section. A component, so the connections are read only where it shows. */
import {useState} from "react"

import {
    findCustomMcpEndpoint,
    mcpEndpointsQueryAtom,
    readMcpConnectionSlug,
    type MCPEndpoint,
} from "@agenta/entities/mcpEndpoint"
import {requirementForItem, type AgentRequirementItem} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import configItemsCatalog from "@agenta/i18n/catalogs/entityUi.configItems"
import integrationViewsCatalog from "@agenta/i18n/catalogs/entityUi.integrationViews"
import itemDescriptorsCatalog from "@agenta/i18n/catalogs/entityUi.itemDescriptors"
import {McpServerMark} from "@agenta/ui/agent-icon"
import {EmptyRow, ListRow} from "@agenta/ui/composed"
import {useIsPanePhone} from "@agenta/ui/pane"
import type {ConfigItemRef} from "@agenta/ui/view-stack"
import {HardDrivesIcon} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import {removeAction} from "./IntegrationRows"
import {
    customMcpEndpoints,
    findMcpIndex,
    mcpItemAddress,
    mcpItemNeedsRepair,
    mcpItemRef,
} from "./mcpRail"
import {withRequirement} from "./needsSetup"
import {statusBadge, statusEnd, type ItemRowStatus} from "./statusBadge"
import {useAgentRequirements} from "./useAgentRequirements"
import type {McpRepairViewParams} from "./views/mcpRepairView"
import {RemoveFromAgentDialog} from "./views/RemoveFromAgentDialog"

export interface McpServersSectionBodyProps {
    /** The agent's saved `mcps`. */
    items: unknown[]
    disabled: boolean
    openServer: (item: ConfigItemRef) => void
    /** For an entry the server view cannot serve. */
    openRepair: (params: McpRepairViewParams) => void
    removeServer: (item: ConfigItemRef) => void
    /** Removes an entry with no address, by its place. */
    removeServerAt: (index: number) => void
    /** The draft and validation marks. The needs-setup check comes on top of them here. */
    statusFor: (item: unknown, index: number) => ItemRowStatus | undefined
}

/** An entry's connection, found by its own slug: a rename must keep the connection. */
const serverOf = (item: unknown, endpoints: MCPEndpoint[], fallback: string) => {
    const record: Record<string, unknown> = item && typeof item === "object" ? {...item} : {}
    const slug = readMcpConnectionSlug(record)
    const endpoint = slug ? findCustomMcpEndpoint(endpoints, slug) : undefined
    const saved = typeof record.name === "string" ? record.name : ""
    return {
        record,
        slug,
        endpoint,
        name: endpoint?.name || saved || slug || fallback,
        /** What shows until the connections load: the tool prefix, never the slug. */
        storedName: saved ? `${saved}_` : null,
    }
}

/** The servers' names in one line, for the section list of a phone. */
export function McpServerNames({items}: {items: unknown[]}) {
    const t = useT(itemDescriptorsCatalog)
    const query = useAtomValue(mcpEndpointsQueryAtom)
    const endpoints = customMcpEndpoints(query.data)
    const fallback = t("entityUi.itemDescriptors.mcpServer")
    const names = items.map((item) => {
        const {name, storedName} = serverOf(item, endpoints, fallback)
        return query.isPending ? (storedName ?? fallback) : name
    })
    return <>{names.join(", ")}</>
}

interface ServerRow {
    index: number
    record: Record<string, unknown>
    /** Null when it has no name, or two entries share every address: only the place names it. */
    ref: ConfigItemRef | null
    endpoint: MCPEndpoint | undefined
    requirement: AgentRequirementItem | undefined
}

export function McpServersSectionBody({
    items,
    disabled,
    openServer,
    openRepair,
    removeServer,
    removeServerAt,
    statusFor,
}: McpServersSectionBodyProps) {
    const t = useT(configItemsCatalog, integrationViewsCatalog, itemDescriptorsCatalog)
    const phone = useIsPanePhone()
    const [removing, setRemoving] = useState<{row: ServerRow; name: string} | null>(null)
    const query = useAtomValue(mcpEndpointsQueryAtom)
    const endpoints = customMcpEndpoints(query.data)
    const requirements = useAgentRequirements()

    if (items.length === 0)
        return (
            <EmptyRow
                icon={<HardDrivesIcon />}
                docsHref="https://docs.agenta.ai/guides/add-an-mcp-server"
            >
                {t("entityUi.configItems.noMcpServersYet")}
            </EmptyRow>
        )

    const open = ({ref, record, endpoint, requirement, index}: ServerRow) => {
        // The head of the server view signs in again; every other problem needs the form.
        const signIn = requirement?.kind === "mcp_sign_in" && endpoint
        if (ref && (signIn || (!requirement && !mcpItemNeedsRepair(record, endpoint))))
            openServer(ref)
        else openRepair(ref ? {item: ref} : {index})
    }

    return (
        <>
            {items.map((item, index) => {
                const fallback = t("entityUi.itemDescriptors.mcpServer")
                const {record, slug, endpoint, ...names} = serverOf(item, endpoints, fallback)
                const title = query.isPending ? names.storedName : names.name
                const name = title ?? fallback
                const ref = mcpItemRef(item, items)
                const row: ServerRow = {
                    index,
                    record,
                    ref: ref && findMcpIndex(items, ref) >= 0 ? ref : null,
                    endpoint,
                    requirement: requirements
                        ? requirementForItem(requirements, {
                              kinds: ["mcp_server", "mcp_sign_in"],
                              slug,
                          })
                        : undefined,
                }
                const found = withRequirement(statusFor(item, index), row.requirement)
                // A phone has no tooltip, so the badge gives the reason itself.
                const status = phone && found?.reason ? {...found, label: found.reason} : found
                const address = mcpItemAddress(record)
                return (
                    <ListRow
                        key={index}
                        mark={<McpServerMark size={24} />}
                        title={title}
                        nameLoading={query.isPending}
                        end={
                            address
                                ? {kind: "value", text: address, badge: statusBadge(status)}
                                : statusEnd(status)
                        }
                        actions={
                            disabled || phone
                                ? undefined
                                : [
                                      removeAction(
                                          t("entityUi.configItems.removeName", {name}),
                                          () => setRemoving({row, name}),
                                      ),
                                  ]
                        }
                        onOpen={() => open(row)}
                    />
                )
            })}
            <RemoveFromAgentDialog
                open={removing !== null}
                name={removing?.name ?? ""}
                body={t("entityUi.integrationViews.connectionStays")}
                onConfirm={() => {
                    if (removing?.row.ref) removeServer(removing.row.ref)
                    else if (removing) removeServerAt(removing.row.index)
                }}
                onCancel={() => setRemoving(null)}
            />
        </>
    )
}
