import {Suspense, useCallback, useRef, useState} from "react"

import {useT, type CatalogKey} from "@agenta/i18n"
import channelsPanelCatalog from "@agenta/i18n/catalogs/channels.panel"
import {message} from "@agenta/ui/app-message"
import {Select, SelectContent, SelectItem, SelectTrigger, SelectValue, Spinner} from "@agenta/ui/ui"
import {ViewStep} from "@agenta/ui/view-stack"
import {Broadcast, ChatCircleText, Code} from "@phosphor-icons/react"

import {ChannelAgentPicker} from "./ChannelAgentPicker"
import {ChannelConnectionList} from "./ChannelConnectionList"
import {ChannelConnectSkeleton} from "./ChannelConnectSkeleton"
import {ChannelsHubView} from "./ChannelsHubView"
import {
    agentConnectionsOf,
    EMPTY_CONNECTIONS,
    liveCountOf,
    NOOP_ACTIONS,
    platformLabel,
} from "./helpers"
import {platformLogo} from "./icons"
import {lazyPanel} from "./lazyPanel"
import {PanelLoadBoundary} from "./PanelLoadBoundary"
import type {
    ChannelConnection,
    ChannelConnections,
    ChannelInstallMode,
    ChannelPlatform,
    ChannelsActions,
    ChannelsPanelAgent,
} from "./types"

/** The title of the connect flow when the agent already has a connection on the platform. */
const ADD_ANOTHER_TITLES: Record<ChannelPlatform, CatalogKey<typeof channelsPanelCatalog>> = {
    slack: "channels.panel.addSlackWorkspace",
    telegram: "channels.panel.addTelegramBot",
    whatsapp: "channels.panel.addWhatsAppNumber",
    discord: "channels.panel.addDiscordBot",
    teams: "channels.panel.addTeamsBot",
    linear: "channels.panel.addLinearWorkspace",
}

const connectFlowPanel = lazyPanel(() =>
    import("./ChannelConnectFlow").then((m) => m.ChannelConnectFlow),
)
const managePanel = lazyPanel(() =>
    import("./ChannelManagePanel").then((m) => m.ChannelManagePanel),
)

/** A lazy view's place while its code loads: the connect flow's shape, else a spinner. */
const PanelLoading = ({route}: {route: ChannelsRoute}) =>
    route.view === "connect" ? (
        <ChannelConnectSkeleton />
    ) : (
        <div className="flex justify-center py-10">
            <Spinner />
        </div>
    )

export interface ChannelsPanelRenderProps {
    open: boolean
    title: string
    /** The agent's name, or a picker to switch agent when the host offers one. */
    subtitle?: React.ReactNode
    onClose: () => void
    children: React.ReactNode
    /** A wider container for code (Publish > API); the channel panels leave it unset. */
    wide?: boolean
    /** Steps back one view; unset on the first view. */
    onBack?: () => void
    /** The mark shown beside the title. */
    icon?: React.ReactNode
}

/** One view of the panel; the panel keeps a stack of them for the back button. */
export type ChannelsRoute =
    | {view: "hub"}
    | {view: "platform"; platform: ChannelPlatform}
    | {
          view: "connect"
          platform: ChannelPlatform
          mode: ChannelInstallMode
          /** Connection ids that existed when the view opened, to spot the new one. */
          known: string[]
          /** The connection a reconnect repairs. */
          connectionId?: string
      }
    | {view: "manage"; platform: ChannelPlatform; connectionId: string | null}
    | {view: "api"}
    /** The agent's embeds, or one of them. */
    | {view: "embed"; connectionId: string | null}
    /** Choose the agent a new connection answers as; needs `agents`. Then `platform`, if given. */
    | {view: "agents"; platform?: ChannelPlatform}

export interface UseChannelPanelOptions {
    /** The agent whose page this is; decides "connected here" versus "connected to X". */
    agentId?: string
    agentName?: string
    /** Seeds the description of a new Slack or Linear app. */
    agentDescription?: string | null
    workspaceName?: string
    connections?: ChannelConnections
    /** True while the host loads `connections` for the first time. */
    loading?: boolean
    loadError?: string | null
    actions?: ChannelsActions
    /** Host-provided sliding container: a drawer on desktop, a Sheet on /m. */
    renderPanel: (props: ChannelsPanelRenderProps) => React.ReactNode
    hostedHandle?: string
    /** The API view's content; the hub lists API only when it is given. */
    api?: React.ReactNode
    /** The embed views' content; the hub lists Embed only when it is given. */
    embed?: (view: EmbedViewProps) => React.ReactNode
    /** Agents to switch between from the header; the header shows the agent's name without it. */
    agents?: ChannelsPanelAgent[]
    /** Switch the panel to another agent; it reopens on that agent's hub. */
    onAgentChange?: (agentId: string) => void
}

export interface EmbedViewProps {
    /** The embed to edit; null lists the agent's embeds. */
    connectionId: string | null
    onOpen: (connectionId: string) => void
    /** Steps back from an embed, e.g. after archiving it. */
    onBack: () => void
}

const knownIds = (connections: ChannelConnections, platform: ChannelPlatform): string[] =>
    [
        ...(connections.allConnections ?? []),
        ...agentConnectionsOf(connections, platform),
        connections[platform],
    ]
        .filter(
            (c): c is ChannelConnection =>
                !!c?.connectionId && c.platform === platform && c.status === "connected",
        )
        .map((c) => c.connectionId as string)

/** One key per distinct view, so a change of view (not a re-render) animates. */
const routeKey = (route: ChannelsRoute, depth: number): string => {
    switch (route.view) {
        case "platform":
            return `${depth}:platform:${route.platform}`
        case "connect":
            return `${depth}:connect:${route.platform}:${route.mode}`
        case "manage":
            return `${depth}:manage:${route.platform}:${route.connectionId ?? ""}`
        case "embed":
            return `${depth}:embed:${route.connectionId ?? ""}`
        default:
            return `${depth}:${route.view}`
    }
}

const findConnection = (
    connections: ChannelConnections,
    platform: ChannelPlatform,
    connectionId: string | null,
): ChannelConnection | null => {
    if (!connectionId) return connections[platform]
    const pool = [
        ...(connections.allConnections ?? []),
        ...agentConnectionsOf(connections, platform),
        connections[platform],
    ]
    return pool.find((c) => c?.connectionId === connectionId) ?? null
}

/** The Publish / channels panel every entry point opens: a stack of views with a back button. */
export const useChannelPanel = ({
    agentId,
    agentName: agentNameOption,
    agentDescription,
    workspaceName: workspaceNameOption,
    connections = EMPTY_CONNECTIONS,
    loading = false,
    loadError = null,
    actions = NOOP_ACTIONS,
    renderPanel,
    hostedHandle = "@agenta",
    api,
    embed,
    agents,
    onAgentChange,
}: UseChannelPanelOptions) => {
    const t = useT(channelsPanelCatalog)
    const agentName = agentNameOption ?? t("channels.panel.yourAgent")
    const workspaceName = workspaceNameOption ?? t("channels.panel.yourWorkspace")
    const [stack, setStack] = useState<ChannelsRoute[]>([])
    // Closing keeps the stack, so the last view stays mounted while the drawer animates out.
    const [isOpen, setIsOpen] = useState(false)
    // Which way the last move went, so the next view slides in from that side.
    const [direction, setDirection] = useState(1)
    const top = stack.at(-1) ?? null
    const topRef = useRef(top)
    topRef.current = top

    // Leaving a connect view drops its polls; one re-read shows an install that finished anyway.
    const reloadAfterConnect = useCallback(() => {
        if (topRef.current?.view === "connect") void actions.reload().catch(() => null)
    }, [actions])

    const close = useCallback(() => {
        reloadAfterConnect()
        setIsOpen(false)
    }, [reloadAfterConnect])

    const back = useCallback(() => {
        reloadAfterConnect()
        setDirection(-1)
        setStack((current) => current.slice(0, -1))
    }, [reloadAfterConnect])

    const push = useCallback((route: ChannelsRoute) => {
        setDirection(1)
        setStack((s) => [...s, route])
    }, [])
    const replace = useCallback((route: ChannelsRoute) => {
        setDirection(1)
        setStack((s) => [...s.slice(0, -1), route])
    }, [])
    /** Opens on `routes`, the last one shown; back walks down the rest. */
    const openRoute = useCallback((...routes: ChannelsRoute[]) => {
        setDirection(1)
        setStack(routes)
        setIsOpen(true)
    }, [])

    const connectRoute = useCallback(
        (platform: ChannelPlatform, mode?: ChannelInstallMode, connectionId?: string) => {
            const mine = agentConnectionsOf(connections, platform)
            // One Agenta bot answers as one agent, so a second Telegram bot is the agent's own.
            const hostedHere = platform === "telegram" && mine.some((c) => c.kind === "hosted")
            return {
                view: "connect",
                platform,
                mode: mode ?? (hostedHere ? "custom" : "hosted"),
                known: knownIds(connections, platform),
                connectionId,
            } satisfies ChannelsRoute
        },
        [connections],
    )

    /** Where a platform opens: connect when nothing answers, else its list or its one connection. */
    const entryRoute = useCallback(
        (platform: ChannelPlatform): ChannelsRoute => {
            const primary = connections[platform]
            const mine = agentConnectionsOf(connections, platform)
            if (!primary || primary.status === "pending") return connectRoute(platform, "hosted")
            if (mine.length > 1) return {view: "platform", platform}
            return {view: "manage", platform, connectionId: primary.connectionId ?? null}
        },
        [connections, connectRoute],
    )

    /** Another agent's platform: its list, or connect when it has none there. */
    const platformRouteFor = useCallback(
        (id: string, platform: ChannelPlatform): ChannelsRoute => {
            const all = connections.allConnections
            const theirs = all?.filter(
                (c) => c.platform === platform && c.agent?.id === id && c.status !== "pending",
            )
            if (theirs && theirs.length === 0) {
                return {
                    view: "connect",
                    platform,
                    mode: "hosted",
                    known: knownIds(connections, platform),
                }
            }
            return {view: "platform", platform}
        },
        [connections],
    )

    const open = useCallback(
        (platform: ChannelPlatform) => openRoute(entryRoute(platform)),
        [openRoute, entryRoute],
    )

    /** Opens on one connection's manage view, over the hub; a pending link opens on its linking step. */
    const openConnection = useCallback(
        (connection: ChannelConnection) => {
            const {platform, connectionId = null} = connection
            if (connection.status === "pending")
                openRoute(
                    {view: "hub"},
                    connectRoute(platform, connection.kind, connectionId ?? undefined),
                )
            else openRoute({view: "hub"}, {view: "manage", platform, connectionId})
        },
        [openRoute, connectRoute],
    )

    const onConnected = async (route: Extract<ChannelsRoute, {view: "connect"}>) => {
        const next = await actions.reload()
        const mine = agentConnectionsOf(next, route.platform)
        const fresh =
            mine.find((c) => c.connectionId && !route.known.includes(c.connectionId)) ??
            mine.find((c) => c.connectionId === route.connectionId) ??
            mine[0]
        // Nothing answers yet (e.g. a hosted link still pending): stay on the connect view.
        if (!fresh?.connectionId) return
        const manage: ChannelsRoute = {
            view: "manage",
            platform: route.platform,
            connectionId: fresh.connectionId,
        }
        // Swap only the view that started the connect; the user may have navigated since.
        setDirection(1)
        setStack((s) => (s.at(-1) === route ? [...s.slice(0, -1), manage] : s))
    }

    const onDisconnect = async (platform: ChannelPlatform, connectionId: string) => {
        let failure: unknown = null
        let notice: string | null = null
        try {
            notice = await actions.disconnect(platform, connectionId)
        } catch (error) {
            failure = error
        }
        // The backend can archive the row and still answer with an error, so re-read either way.
        const next = await actions.reload().catch(() => null)
        const remaining = next
            ? agentConnectionsOf(next, platform).filter((c) => c.connectionId !== connectionId)
            : []
        if (failure) {
            const gone =
                next !== null &&
                next[platform]?.connectionId !== connectionId &&
                !agentConnectionsOf(next, platform).some((c) => c.connectionId === connectionId)
            if (!gone) throw failure
        }
        message.success(
            notice ?? t("channels.panel.disconnected", {platform: platformLabel(platform)}),
        )
        if (stack.length > 1) {
            setDirection(-1)
            setStack((s) => s.slice(0, -1))
            return
        }
        // Opened straight on this connection: stay on what the agent still answers through.
        if (remaining.length > 1) replace({view: "platform", platform})
        else if (remaining[0]?.connectionId)
            replace({view: "manage", platform, connectionId: remaining[0].connectionId})
        else setIsOpen(false)
    }

    const renderView = (route: ChannelsRoute) => {
        switch (route.view) {
            case "hub":
                return (
                    <ChannelsHubView
                        agentId={agentId}
                        connections={connections}
                        loading={loading}
                        loadError={loadError}
                        onRetry={() => actions.reload().then(() => undefined)}
                        showApi={!!api}
                        apiLive={!!agentId}
                        hostedHandle={hostedHandle}
                        onOpenPlatform={(platform) => push(entryRoute(platform))}
                        onOpenConnection={(platform, connectionId) =>
                            push({view: "manage", platform, connectionId})
                        }
                        onAdd={(platform) => push(connectRoute(platform))}
                        onOpenApi={() => push({view: "api"})}
                        showEmbed={!!embed}
                        onOpenEmbed={() => push({view: "embed", connectionId: null})}
                    />
                )
            case "platform":
                return (
                    <ChannelConnectionList
                        platform={route.platform}
                        connections={agentConnectionsOf(connections, route.platform)}
                        hostedHandle={hostedHandle}
                        onSelect={(connectionId) =>
                            push({view: "manage", platform: route.platform, connectionId})
                        }
                        onAdd={() => push(connectRoute(route.platform))}
                    />
                )
            case "connect": {
                const ChannelConnectFlow = connectFlowPanel()
                return (
                    <ChannelConnectFlow
                        key={`${route.platform}-${route.mode}`}
                        platform={route.platform}
                        agentName={agentNameOption}
                        agentDescription={agentDescription}
                        workspaceName={workspaceName}
                        hostedHandle={hostedHandle}
                        actions={actions}
                        initialMode={route.mode}
                        knownConnectionIds={route.known}
                        adding={agentConnectionsOf(connections, route.platform).length > 0}
                        hostedConnectedHere={
                            route.platform === "telegram" &&
                            agentConnectionsOf(connections, "telegram").some(
                                (c) => c.kind === "hosted",
                            )
                        }
                        onConnected={() => onConnected(route)}
                    />
                )
            }
            case "manage": {
                const ChannelManagePanel = managePanel()
                const connection = findConnection(connections, route.platform, route.connectionId)
                if (!connection) return null
                return (
                    <ChannelManagePanel
                        key={connection.connectionId ?? route.platform}
                        connection={connection}
                        agentId={agentId}
                        agentName={agentName}
                        workspaceName={workspaceName}
                        hostedHandle={hostedHandle}
                        actions={actions}
                        onAdd={() => push(connectRoute(route.platform))}
                        onUseOwnBot={() => push(connectRoute(route.platform, "custom"))}
                        onReconnect={() =>
                            push(
                                connectRoute(
                                    route.platform,
                                    connection.kind,
                                    connection.connectionId,
                                ),
                            )
                        }
                        onConnectHere={async () => {
                            if (!connection.connectionId) {
                                throw new Error(t("channels.panel.noIdYet"))
                            }
                            await actions.connectHere(route.platform, connection.connectionId)
                            await actions.reload()
                        }}
                        onDisconnect={async () => {
                            if (!connection.connectionId) {
                                throw new Error(t("channels.panel.noIdYet"))
                            }
                            await onDisconnect(route.platform, connection.connectionId)
                        }}
                        onTurnOn={async () => {
                            if (!connection.connectionId) {
                                throw new Error(t("channels.panel.noIdYet"))
                            }
                            await actions.turnOn(route.platform, connection.connectionId)
                            await actions.reload()
                        }}
                    />
                )
            }
            case "api":
                return api ?? null
            case "embed":
                return (
                    embed?.({
                        connectionId: route.connectionId,
                        onOpen: (connectionId) => push({view: "embed", connectionId}),
                        onBack: back,
                    }) ?? null
                )
            case "agents":
                return (
                    <ChannelAgentPicker
                        agents={agents ?? []}
                        connections={connections}
                        platform={route.platform}
                        onSelect={(id) => {
                            onAgentChange?.(id)
                            push(
                                route.platform
                                    ? platformRouteFor(id, route.platform)
                                    : {view: "hub"},
                            )
                        }}
                    />
                )
        }
    }

    const headerOf = (route: ChannelsRoute): {title: string; icon: React.ReactNode} => {
        switch (route.view) {
            case "hub":
                return {title: t("channels.panel.publish"), icon: <Broadcast size={18} />}
            case "api":
                return {title: t("channels.panel.api"), icon: <Code size={18} />}
            case "embed":
                return {
                    title: t("channels.panel.embed"),
                    icon: <ChatCircleText size={18} />,
                }
            case "agents":
                return {
                    title: t("channels.panel.connectChannel"),
                    icon: <Broadcast size={18} />,
                }
            case "connect": {
                const label = platformLabel(route.platform)
                const hasAny = agentConnectionsOf(connections, route.platform).length > 0
                const title = !hasAny
                    ? t("channels.panel.connectPlatform", {platform: label})
                    : t(ADD_ANOTHER_TITLES[route.platform])
                return {title, icon: platformLogo(route.platform, 18)}
            }
            default:
                return {
                    title: platformLabel(route.platform),
                    icon: platformLogo(route.platform, 18),
                }
        }
    }

    const switchAgent = (id: string) => {
        reloadAfterConnect()
        onAgentChange?.(id)
        setDirection(1)
        // Keep the open platform; the picker stays under the hub so back still offers the others.
        const platform = top && top.view !== "agents" && "platform" in top ? top.platform : null
        setStack((s) => [
            ...(s[0]?.view === "agents" ? [s[0]] : []),
            {view: "hub"},
            ...(platform ? [platformRouteFor(id, platform)] : []),
        ])
    }

    const subtitle =
        agents?.length && onAgentChange && top?.view !== "agents" ? (
            <Select value={agentId} onValueChange={switchAgent}>
                <SelectTrigger
                    variant="ghost"
                    size="sm"
                    aria-label={t("channels.panel.agent")}
                    className="h-auto w-auto max-w-full px-0 text-meta text-muted-foreground"
                    data-testid="channels-panel-agent"
                >
                    <SelectValue />
                </SelectTrigger>
                <SelectContent align="start" className="w-auto min-w-[220px] max-w-[320px]">
                    {agents.map((agent) => {
                        const live = liveCountOf(connections, agent.id)
                        return (
                            <SelectItem key={agent.id} value={agent.id}>
                                {live
                                    ? t("channels.panel.agentLive", {
                                          name: agent.name,
                                          count: live,
                                      })
                                    : agent.name}
                            </SelectItem>
                        )
                    })}
                </SelectContent>
            </Select>
        ) : top?.view === "agents" ? (
            t("channels.panel.chooseAgent")
        ) : (
            agentName
        )

    const header = top ? headerOf(top) : null
    const panel =
        top && header
            ? renderPanel({
                  open: isOpen,
                  title: header.title,
                  subtitle,
                  icon: header.icon,
                  onBack: stack.length > 1 ? back : undefined,
                  onClose: close,
                  children: (
                      <ViewStep
                          step={routeKey(top, stack.length)}
                          direction={direction < 0 ? "back" : "forward"}
                          className="flex min-h-full flex-1 flex-col"
                      >
                          <PanelLoadBoundary>
                              {() => (
                                  <Suspense fallback={<PanelLoading route={top} />}>
                                      {renderView(top)}
                                  </Suspense>
                              )}
                          </PanelLoadBoundary>
                      </ViewStep>
                  ),
              })
            : null

    return {open, openRoute, openConnection, close, panel}
}
