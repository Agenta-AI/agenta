import {Suspense, useCallback, useRef, useState} from "react"

import {useT, type CatalogKey} from "@agenta/i18n"
import channelsPanelCatalog from "@agenta/i18n/catalogs/channels.panel"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {EmptyBlock} from "@agenta/ui/composed"
import {usePaneToast, type PaneAction, type PaneCrumb, type PaneMenuItem} from "@agenta/ui/pane"
import {ViewStep} from "@agenta/ui/view-stack"
import {
    ArrowLeftIcon,
    BroadcastIcon,
    ChatCircleTextIcon,
    CodeIcon,
    PlugsIcon,
} from "@phosphor-icons/react"

import {ChannelAgentPicker} from "./ChannelAgentPicker"
import {ChannelConnectionList} from "./ChannelConnectionList"
import {ChannelConnectSkeleton} from "./ChannelConnectSkeleton"
import {ChannelList} from "./ChannelList"
import {ChannelManageSkeleton} from "./ChannelManageSkeleton"
import {
    connectRoute,
    entryRoute,
    findConnection,
    platformRouteFor,
    routeKey,
    type ChannelsRoute,
} from "./channelRoutes"
import {ChannelsAgentSelect} from "./ChannelsAgentSelect"
import {agentConnectionsOf, EMPTY_CONNECTIONS, NOOP_ACTIONS, platformLabel} from "./helpers"
import {platformLogo} from "./icons"
import {lazyPanel} from "./lazyPanel"
import {PanelLoadBoundary} from "./PanelLoadBoundary"
import type {
    ChannelConnection,
    ChannelConnections,
    ChannelPlatform,
    ChannelsActions,
    ChannelsPanelAgent,
} from "./types"
import {ChannelViewChromeHost} from "./viewChrome"

/** The title of the connect flow when the agent already has a connection on the platform. */
const ADD_ANOTHER_TITLES: Record<ChannelPlatform, CatalogKey<typeof channelsPanelCatalog>> = {
    slack: "channels.panel.addSlackWorkspace",
    telegram: "channels.panel.addTelegramBot",
    whatsapp: "channels.panel.addWhatsAppNumber",
    discord: "channels.panel.addDiscordBot",
    teams: "channels.panel.addTeamsBot",
}

const connectFlowPanel = lazyPanel(() =>
    import("./ChannelConnectFlow").then((m) => m.ChannelConnectFlow),
)
const managePanel = lazyPanel(() =>
    import("./ChannelManagePanel").then((m) => m.ChannelManagePanel),
)

/** A lazy view's place while its code loads. */
const PanelLoading = ({route, onCancel}: {route: ChannelsRoute; onCancel: () => void}) =>
    route.view === "connect" ? (
        <ChannelConnectSkeleton platform={route.platform} mode={route.mode} onCancel={onCancel} />
    ) : (
        <ChannelManageSkeleton />
    )

export interface ChannelsPanelRenderProps {
    open: boolean
    title: string
    /** The agent's name, or a picker to switch agent when the host offers one. */
    subtitle?: React.ReactNode
    onClose: () => void
    children: React.ReactNode
    /** Steps back one view; unset on the first view. */
    onBack?: () => void
    /** The mark shown beside the title. */
    icon?: React.ReactNode
    /** The path under the root of the panel; the last one is the open view. */
    crumbs: readonly PaneCrumb[]
    /** The header actions and the ··· rows of the open view. */
    actions?: readonly PaneAction[]
    menu?: readonly PaneMenuItem[]
}

export interface UseChannelPanelOptions {
    /** The agent whose page this is; decides "connected here" versus "connected to X". */
    agentId?: string
    agentName?: string
    /** Seeds the description of a new Slack app. */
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
    const t = useT(channelsPanelCatalog, commonCatalog)
    const toast = usePaneToast()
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

    /** One view back, or out of the first one. */
    const leaveView = stack.length > 1 ? back : close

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

    const open = useCallback(
        (platform: ChannelPlatform) => openRoute(entryRoute(connections, platform)),
        [openRoute, connections],
    )

    /** Opens on one connection's manage view, over the hub; a pending link opens on its linking step. */
    const openConnection = useCallback(
        (connection: ChannelConnection) => {
            const {platform, connectionId = null} = connection
            if (connection.status === "pending")
                openRoute(
                    {view: "hub"},
                    connectRoute(connections, platform, connection.kind, connectionId ?? undefined),
                )
            else openRoute({view: "hub"}, {view: "manage", platform, connectionId})
        },
        [openRoute, connections],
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
        try {
            await actions.disconnect(platform, connectionId)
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
        toast.show({
            kind: "success",
            text: t("channels.panel.disconnected", {platform: platformLabel(platform)}),
        })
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
                    <ChannelList
                        agentId={agentId}
                        connections={connections}
                        loading={loading}
                        loadError={loadError}
                        onRetry={actions.reload}
                        hostedHandle={hostedHandle}
                        onOpenPlatform={(platform) => push(entryRoute(connections, platform))}
                        onOpenConnection={(platform, connectionId) =>
                            push({view: "manage", platform, connectionId})
                        }
                        onOpenApi={api ? () => push({view: "api"}) : undefined}
                        onOpenEmbed={
                            embed ? () => push({view: "embed", connectionId: null}) : undefined
                        }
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
                        onAdd={() => push(connectRoute(connections, route.platform))}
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
                        onCancel={leaveView}
                    />
                )
            }
            case "manage": {
                const ChannelManagePanel = managePanel()
                const connection = findConnection(connections, route.platform, route.connectionId)
                if (!connection)
                    return loading ? (
                        <ChannelManageSkeleton />
                    ) : (
                        <EmptyBlock
                            icon={<PlugsIcon />}
                            title={t("channels.panel.connectionGone")}
                            action={{
                                label: t("common.back"),
                                icon: <ArrowLeftIcon />,
                                onSelect: leaveView,
                            }}
                        />
                    )
                return (
                    <ChannelManagePanel
                        key={connection.connectionId ?? route.platform}
                        connection={connection}
                        agentId={agentId}
                        agentName={agentName}
                        workspaceName={workspaceName}
                        hostedHandle={hostedHandle}
                        actions={actions}
                        onCancel={leaveView}
                        onAdd={() => push(connectRoute(connections, route.platform))}
                        onUseOwnBot={() =>
                            push(connectRoute(connections, route.platform, "custom"))
                        }
                        onReconnect={() =>
                            push(
                                connectRoute(
                                    connections,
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
                                    ? platformRouteFor(connections, id, route.platform)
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
                return {title: t("channels.panel.publish"), icon: <BroadcastIcon size={18} />}
            case "api":
                return {title: t("channels.panel.api"), icon: <CodeIcon size={18} />}
            case "embed":
                return {
                    title: t("channels.panel.embed"),
                    icon: <ChatCircleTextIcon size={18} />,
                }
            case "agents":
                return {
                    title: t("channels.panel.connectChannel"),
                    icon: <BroadcastIcon size={18} />,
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
            ...(platform ? [platformRouteFor(connections, id, platform)] : []),
        ])
    }

    const subtitle =
        agents?.length && onAgentChange && top?.view !== "agents" ? (
            <ChannelsAgentSelect
                agents={agents}
                agentId={agentId}
                connections={connections}
                onChange={switchAgent}
            />
        ) : top?.view === "agents" ? (
            t("channels.panel.chooseAgent")
        ) : (
            agentName
        )

    const goTo = (depth: number) => {
        reloadAfterConnect()
        setDirection(-1)
        setStack((current) => current.slice(0, depth + 1))
    }

    const header = top ? headerOf(top) : null
    const panel =
        top && header ? (
            <ChannelViewChromeHost
                render={({title, step, actions: headerActions, menu}, leave, view) => {
                    const crumbs: PaneCrumb[] = stack.map((route, depth) => ({
                        key: routeKey(route, depth),
                        title:
                            route === top && title === null
                                ? {kind: "loading"}
                                : {
                                      kind: "text",
                                      text:
                                          (route === top ? title : undefined) ??
                                          headerOf(route).title,
                                  },
                        onSelect: route === top ? step?.onExit : () => leave(() => goTo(depth)),
                    }))
                    if (step) crumbs.push({key: "step", title: {kind: "text", text: step.title}})
                    const backOne = stack.length > 1 ? () => leave(back) : undefined
                    return renderPanel({
                        open: isOpen,
                        title: step?.title ?? title ?? header.title,
                        subtitle,
                        icon: header.icon,
                        crumbs,
                        actions: headerActions,
                        menu,
                        onBack: step ? step.onBack : backOne,
                        onClose: () => leave(close),
                        children: view,
                    })
                }}
            >
                <ViewStep
                    step={routeKey(top, stack.length)}
                    direction={direction < 0 ? "back" : "forward"}
                    className="flex min-h-full flex-1 flex-col"
                >
                    <PanelLoadBoundary>
                        {() => (
                            <Suspense fallback={<PanelLoading route={top} onCancel={leaveView} />}>
                                {renderView(top)}
                            </Suspense>
                        )}
                    </PanelLoadBoundary>
                </ViewStep>
            </ChannelViewChromeHost>
        ) : null

    return {open, openRoute, openConnection, close, panel, isOpen: isOpen && top !== null}
}
