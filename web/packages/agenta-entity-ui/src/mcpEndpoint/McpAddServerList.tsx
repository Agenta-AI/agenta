/** "Add MCP server": pick one of the project's servers for this agent, or connect a new one. */
import {useState} from "react"

import type {McpConnectionStatus} from "@agenta/entities/mcpEndpoint"
import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import addSubagentCatalog from "@agenta/i18n/catalogs/entityUi.addSubagent"
import integrationDrawerCatalog from "@agenta/i18n/catalogs/entityUi.integrationDrawer"
import integrationViewsCatalog from "@agenta/i18n/catalogs/entityUi.integrationViews"
import mcpConnectCatalog from "@agenta/i18n/catalogs/entityUi.mcpConnect"
import mcpViewsCatalog from "@agenta/i18n/catalogs/entityUi.mcpViews"
import needsSetupCatalog from "@agenta/i18n/catalogs/entityUi.needsSetup"
import {McpServerMark} from "@agenta/ui/agent-icon"
import {
    EmptyBlock,
    ErrorBlock,
    GroupLabel,
    ListGroup,
    ListGroupSkeleton,
    ListRow,
    type RowMenuItem,
} from "@agenta/ui/composed"
import {ArrowClockwiseIcon} from "@agenta/ui/icons"
import {MagnifyingGlassIcon, MinusCircleIcon, PlusIcon, TrashIcon} from "@phosphor-icons/react"

import {MCP_STATUS_FIX} from "./mcpStatusFix"

/** One server of the project's registry, as this list needs it. */
export interface McpConnectionOption {
    /** The slug the gateway resolves at run time, and this row's key. */
    slug: string
    name: string
    host: string
    status: McpConnectionStatus
    /** Already on the agent being edited. */
    added: boolean
}

export interface McpAddServerListProps {
    /** The project's servers, sorted by name. When their read failed, the agent's own. */
    options: McpConnectionOption[]
    load: "loading" | "failed" | "ready"
    retrying: boolean
    /** The server that is being added: the rest waits. */
    adding?: {slug: string; name: string} | null
    /** Reads the servers again. */
    onRefresh: () => void
    onConnectServer: () => void
    /** Adds the server to the agent. */
    onAdd: (option: McpConnectionOption) => void
    /** Runs the sign-in alone. */
    onReconnect: (option: McpConnectionOption) => void
    /** Asks, then deletes the project's connection. */
    onDelete: (option: McpConnectionOption) => void
    /** Asks, then takes the server off the agent. Absent for a read-only agent. */
    onRemoveFromAgent?: (option: McpConnectionOption) => void
}

export function McpAddServerList({
    options,
    load,
    retrying,
    adding = null,
    onRefresh,
    onConnectServer,
    onAdd,
    onReconnect,
    onDelete,
    onRemoveFromAgent,
}: McpAddServerListProps) {
    const t = useT(
        mcpConnectCatalog,
        mcpViewsCatalog,
        needsSetupCatalog,
        integrationDrawerCatalog,
        integrationViewsCatalog,
        commonCatalog,
        addSubagentCatalog,
    )
    const [search, setSearch] = useState("")

    if (load === "ready" && options.length === 0)
        return (
            <EmptyBlock
                icon={<McpServerMark size={40} />}
                title={t("entityUi.mcpConnect.noServersYet")}
                description={t("entityUi.mcpConnect.noServersYetBody")}
                action={{
                    label: t("entityUi.mcpConnect.connect"),
                    icon: <PlusIcon />,
                    tone: "primary",
                    onSelect: onConnectServer,
                }}
            />
        )

    const query = search.trim().toLowerCase()
    const visible = options.filter(({name, host}) =>
        [name, host].some((text) => text.toLowerCase().includes(query)),
    )
    const connected = (option: McpConnectionOption) => option.status === "connected"
    const groups = [
        {
            key: "agent",
            label: t("entityUi.mcpConnect.onThisAgent"),
            rows: visible.filter((option) => option.added),
        },
        {
            key: "connected",
            label: t("common.connected"),
            rows: visible.filter((option) => !option.added && connected(option)),
        },
        {
            key: "notConnected",
            label: t("common.notConnected"),
            rows: visible.filter((option) => !option.added && !connected(option)),
        },
    ].filter((group) => group.rows.length > 0)

    const menuItems = (option: McpConnectionOption): RowMenuItem[] => [
        {
            key: "refresh",
            label: t("entityUi.integrationDrawer.refresh"),
            icon: <ArrowClockwiseIcon />,
            onSelect: onRefresh,
        },
        ...(option.added && onRemoveFromAgent
            ? [
                  {
                      key: "remove",
                      label: t("entityUi.integrationViews.removeFromAgent"),
                      icon: <MinusCircleIcon />,
                      tone: "destructive" as const,
                      onSelect: () => onRemoveFromAgent(option),
                  },
              ]
            : []),
        // Without the registry there is no connection to delete.
        ...(load === "ready"
            ? [
                  {
                      key: "delete",
                      label: t("entityUi.integrationDrawer.delete"),
                      icon: <TrashIcon />,
                      tone: "destructive" as const,
                      onSelect: () => onDelete(option),
                  },
              ]
            : []),
    ]
    const row = (option: McpConnectionOption) => {
        const fix = option.status === "connected" ? null : MCP_STATUS_FIX[option.status]
        const canAdd = !option.added && !fix
        const busyLabel = adding
            ? t("entityUi.addSubagent.addingName", {name: adding.name})
            : undefined
        const busy = adding?.slug === option.slug
        return (
            <ListRow
                key={option.slug}
                mark={<McpServerMark />}
                title={option.name}
                tooltip={option.host}
                end={
                    busy && busyLabel
                        ? {kind: "busy", label: busyLabel}
                        : fix
                          ? {
                                kind: "action",
                                label: t(fix.action),
                                onSelect: () => onReconnect(option),
                                disabledReason: busyLabel,
                                badge: {kind: "status", tone: "warning", label: t(fix.reason)},
                            }
                          : undefined
                }
                actions={
                    canAdd && !adding
                        ? [
                              {
                                  key: "add",
                                  label: t("entityUi.mcpConnect.addToAgent"),
                                  icon: <PlusIcon />,
                                  onSelect: () => onAdd(option),
                              },
                          ]
                        : []
                }
                menu={
                    busy || (fix && !option.added)
                        ? undefined
                        : {
                              label: t("entityUi.integrationDrawer.connectionActions"),
                              items: menuItems(option),
                              disabledReason: busyLabel,
                          }
                }
                onPick={canAdd ? () => onAdd(option) : undefined}
                disabledReason={busy ? undefined : busyLabel}
            />
        )
    }

    const loading = load === "loading"
    const noMatch = load === "ready" && groups.length === 0
    return (
        // Spaced by the labels, not by a gap, so the search keeps its place while the groups change.
        <div className="flex min-w-0 flex-col">
            <div className="pb-1">
                <GroupLabel
                    text={loading ? "loading" : groups.length === 0 ? "hidden" : undefined}
                    search={{
                        value: search,
                        onChange: setSearch,
                        placeholder: t("entityUi.mcpConnect.searchServers"),
                        disabled: load === "failed" || Boolean(adding),
                    }}
                >
                    {groups[0]?.label ?? t("entityUi.mcpConnect.onThisAgent")}
                </GroupLabel>
            </div>
            {loading ? (
                <div role="status" aria-busy aria-label={t("common.loading")}>
                    <ListGroupSkeleton rows={3} />
                </div>
            ) : null}
            {groups.map((group, index) => (
                <div key={group.key} className="flex min-w-0 flex-col">
                    {index > 0 ? (
                        <div className="pb-1 pt-4">
                            <GroupLabel>{group.label}</GroupLabel>
                        </div>
                    ) : null}
                    <ListGroup aria-label={group.label} menusAtRest>
                        {group.rows.map(row)}
                    </ListGroup>
                </div>
            ))}
            {load === "failed" ? (
                <ErrorBlock
                    title={t("entityUi.mcpConnect.serversUnavailable")}
                    onRetry={onRefresh}
                    retrying={retrying}
                />
            ) : null}
            {noMatch ? (
                <EmptyBlock
                    icon={<MagnifyingGlassIcon />}
                    title={t("entityUi.mcpConnect.noServersMatch", {query: search.trim()})}
                    description={t("entityUi.mcpConnect.tryAnotherName")}
                    action={{clearSearch: () => setSearch("")}}
                />
            ) : null}
        </div>
    )
}
