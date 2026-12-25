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
import {SkeletonBlock} from "@agenta/ui/ui"
import type {ConfigItemRef} from "@agenta/ui/view-stack"
import {HardDrivesIcon} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import {removableRow} from "./IntegrationRows"
import {customMcpEndpoints, findMcpIndex, mcpItemNeedsRepair, mcpItemRef} from "./mcpRail"
import {needsSetupStatus} from "./needsSetup"
import {statusBadge, type ItemRowStatus} from "./statusBadge"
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
                const record: Record<string, unknown> =
                    item && typeof item === "object" ? {...item} : {}
                const address = mcpItemRef(item, items)
                const slug = readMcpConnectionSlug(record)
                const row: ServerRow = {
                    index,
                    record,
                    ref: address && findMcpIndex(items, address) >= 0 ? address : null,
                    // The slug it points at, never one made from its name: a renamed item must
                    // not point at another connection.
                    endpoint: slug ? findCustomMcpEndpoint(endpoints, slug) : undefined,
                    requirement: requirements
                        ? requirementForItem(requirements, {
                              kinds: ["mcp_server", "mcp_sign_in"],
                              slug,
                          })
                        : undefined,
                }
                const prefix = typeof record.name === "string" ? record.name : ""
                const name =
                    row.endpoint?.name ||
                    (query.isPending && prefix ? `${prefix}_` : prefix) ||
                    slug ||
                    t("entityUi.itemDescriptors.mcpServer")
                const saved = statusFor(item, index)
                // An entry that cannot be read comes first, then what blocks a run.
                const status =
                    saved?.tone === "invalid" || !row.requirement
                        ? saved
                        : needsSetupStatus(row.requirement)
                return (
                    <ListRow
                        key={index}
                        mark={
                            query.isPending ? (
                                <SkeletonBlock shape="mark" className="size-6" />
                            ) : (
                                <McpServerMark size={24} />
                            )
                        }
                        title={name}
                        {...removableRow(
                            // A phone has no tooltip, so the badge gives the reason itself.
                            statusBadge(
                                phone && status?.reason
                                    ? {...status, label: status.reason}
                                    : status,
                            ),
                            !disabled &&
                                !phone && {
                                    label: t("entityUi.configItems.removeName", {name}),
                                    onSelect: () => setRemoving({row, name}),
                                },
                        )}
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
