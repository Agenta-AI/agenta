/** "Add MCP server": pick one of the project's servers for this agent, or connect a new one. */
import {useState} from "react"

import type {McpConnectionStatus} from "@agenta/entities/mcpEndpoint"
import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import integrationDrawerCatalog from "@agenta/i18n/catalogs/entityUi.integrationDrawer"
import integrationViewsCatalog from "@agenta/i18n/catalogs/entityUi.integrationViews"
import mcpConnectCatalog from "@agenta/i18n/catalogs/entityUi.mcpConnect"
import mcpViewsCatalog from "@agenta/i18n/catalogs/entityUi.mcpViews"
import needsSetupCatalog from "@agenta/i18n/catalogs/entityUi.needsSetup"
import {McpServerMark} from "@agenta/ui/agent-icon"
import {
    EmptyBlock,
    ErrorBlock,
    ListGroup,
    ListGroupSkeleton,
    ListRow,
    SearchInput,
    type RowMenuItem,
} from "@agenta/ui/composed"
import {Button} from "@agenta/ui/ui"
import {
    ArrowClockwiseIcon,
    MagnifyingGlassIcon,
    MinusCircleIcon,
    PlusIcon,
    TrashIcon,
} from "@phosphor-icons/react"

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
    /** Reads the servers again. */
    onRefresh: () => void
    onConnectServer: () => void
    /** Adds the server to the agent; the list is off until it settles. */
    onAdd: (option: McpConnectionOption) => Promise<void>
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
    )
    const [search, setSearch] = useState("")
    // One write in flight at a time: two overlapping adds both start from the same list.
    const [adding, setAdding] = useState<string | null>(null)

    if (load === "ready" && options.length === 0)
        return (
            <EmptyBlock
                icon={<McpServerMark size={40} />}
                title={t("entityUi.mcpConnect.noServersYet")}
                description={t("entityUi.mcpConnect.noServersYetBody")}
                action={{
                    label: t("entityUi.mcpConnect.connect"),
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

    const add = (option: McpConnectionOption) => {
        setAdding(option.slug)
        void onAdd(option).finally(() => setAdding(null))
    }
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
        const canAdd = !option.added && !fix && !adding
        return (
            <ListRow
                key={option.slug}
                mark={<McpServerMark />}
                title={option.name}
                tooltip={option.host}
                inactive={adding !== null}
                end={
                    adding === option.slug
                        ? {kind: "busy", label: t("entityUi.mcpConnect.addToAgent")}
                        : fix
                          ? {
                                kind: "action",
                                label: t(fix.action),
                                onSelect: () => onReconnect(option),
                                badge: {kind: "status", tone: "warning", label: t(fix.reason)},
                            }
                          : undefined
                }
                actions={
                    canAdd
                        ? [
                              {
                                  key: "add",
                                  label: t("entityUi.mcpConnect.addToAgent"),
                                  icon: <PlusIcon />,
                                  onSelect: () => add(option),
                              },
                          ]
                        : []
                }
                menu={
                    adding || (fix && !option.added)
                        ? undefined
                        : {
                              label: t("entityUi.integrationDrawer.connectionActions"),
                              items: menuItems(option),
                          }
                }
                onPick={canAdd ? () => add(option) : undefined}
            />
        )
    }

    return (
        <>
            <div className="flex items-center gap-2">
                <SearchInput
                    className="min-w-0 flex-1"
                    placeholder={t("entityUi.mcpConnect.searchServers")}
                    aria-label={t("entityUi.mcpConnect.searchServers")}
                    value={search}
                    onValueChange={setSearch}
                    disabled={load !== "ready" || adding !== null}
                />
                <Button variant="outline" onClick={onConnectServer} disabled={adding !== null}>
                    <PlusIcon data-icon="inline-start" />
                    {t("entityUi.mcpConnect.connect")}
                </Button>
            </div>
            {groups.map((group) => (
                <ListGroup key={group.key} label={{children: group.label}} menusAtRest>
                    {group.rows.map(row)}
                </ListGroup>
            ))}
            {load === "loading" ? <ListGroupSkeleton rows={3} label mark /> : null}
            {load === "failed" ? (
                <ErrorBlock
                    title={t("entityUi.mcpConnect.serversUnavailable")}
                    onRetry={onRefresh}
                    retrying={retrying}
                />
            ) : null}
            {load === "ready" && groups.length === 0 ? (
                <EmptyBlock
                    icon={<MagnifyingGlassIcon />}
                    title={t("entityUi.mcpConnect.noServersMatch", {query: search.trim()})}
                    description={t("entityUi.mcpConnect.tryAnotherName")}
                    action={{label: t("common.clearSearch"), onSelect: () => setSearch("")}}
                />
            ) : null}
        </>
    )
}
