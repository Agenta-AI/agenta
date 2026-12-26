import {useEffect, useRef, useState} from "react"

import {useT} from "@agenta/i18n"
import agentChannelsCatalog from "@agenta/i18n/catalogs/agentPages.channels"
import channelsHubCatalog from "@agenta/i18n/catalogs/channels.hub"
import channelsPageCatalog from "@agenta/i18n/catalogs/channels.page"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {
    Banner,
    IconTile,
    ListGroup,
    ListRow,
    ListRowSkeleton,
    type ListRowEnd,
} from "@agenta/ui/composed"
import {PaneBody, PaneFooterSlotContext, PaneInnerView} from "@agenta/ui/pane"
import {PhoneScreenHeader, useIsPhone} from "@agenta/ui/phone"
import {Sheet, SheetContent, SheetTitle} from "@agenta/ui/ui"
import {ChatCircleTextIcon, CodeIcon} from "@phosphor-icons/react"

import {
    CHANNEL_PLATFORMS,
    EMPTY_CONNECTIONS,
    agentConnectionsOf,
    botHandle,
    connectionLabel,
    platformLabel,
    summarizeConnection,
} from "./helpers"
import {platformLogo} from "./icons"
import {channelSharingCopy} from "./sharingCopy"
import {
    useChannelPanel,
    type ChannelsPanelRenderProps,
    type UseChannelPanelOptions,
} from "./useChannelPanel"

/** Drawn inside a `PaneRoot`, whose header and footer an open view takes. */
export interface AgentChannelsViewProps extends Pick<
    UseChannelPanelOptions,
    | "agentName"
    | "agentDescription"
    | "workspaceName"
    | "connections"
    | "loading"
    | "loadError"
    | "actions"
    | "hostedHandle"
    | "api"
    | "embed"
> {
    agentId: string
    /** The names of the agent's embeds; undefined while they are not known. */
    embedNames?: readonly string[]
    /** The agent's Channels page. */
    page?: boolean
    /** A manage view or connect steps opened or closed in place of the list. */
    onOpenViewChange?: (open: boolean) => void
}

/**
 * The Channels page of an agent, and the Channels tab of the agent's right panel. A row opens the
 * channel's manage view or its connect steps in place, under the breadcrumb "Channels › Slack".
 * Changes apply at once.
 */
export const AgentChannelsView = (props: AgentChannelsViewProps) => {
    const {open, openRoute, panel} = useChannelPanel({
        ...props,
        renderPanel: (view) =>
            view.open ? <OpenChannelView {...view} page={props.page ?? false} /> : null,
    })
    const viewOpen = Boolean(panel)
    const {onOpenViewChange} = props
    useEffect(() => {
        onOpenViewChange?.(viewOpen)
    }, [viewOpen, onOpenViewChange])

    const list = useRef<HTMLDivElement>(null)
    // Read before the commit that hides the list with the row in it.
    const [opener, setOpener] = useState<Element | null>(null)
    const [wasOpen, setWasOpen] = useState(viewOpen)
    if (viewOpen !== wasOpen) {
        setWasOpen(viewOpen)
        if (viewOpen) setOpener(document.activeElement)
    }
    useEffect(() => {
        if (wasOpen || !opener) return
        setOpener(null)
        // A channel that was connected or removed has a new row.
        const back =
            opener instanceof HTMLElement && list.current?.contains(opener) ? opener : list.current
        back?.focus({preventScroll: true})
    }, [wasOpen, opener])
    return (
        <>
            {panel}
            {/* An open view takes the place of the list, which keeps its scroll. */}
            <div
                ref={list}
                tabIndex={-1}
                className={panel ? "hidden" : "flex min-h-0 flex-1 flex-col outline-none"}
            >
                <ChannelList {...props} open={open} openRoute={openRoute} />
            </div>
        </>
    )
}

type ChannelPanel = ReturnType<typeof useChannelPanel>

/** One group: the connected channels, the others, then API and Embed. A row opens its view. */
const ChannelList = ({
    agentId,
    connections = EMPTY_CONNECTIONS,
    loading = false,
    loadError = null,
    actions,
    hostedHandle,
    api,
    embed,
    embedNames,
    open,
    openRoute,
}: AgentChannelsViewProps & Pick<ChannelPanel, "open" | "openRoute">) => {
    const t = useT(agentChannelsCatalog, channelsHubCatalog, channelsPageCatalog, commonCatalog)
    const [retrying, setRetrying] = useState(false)

    const rows = CHANNEL_PLATFORMS.map((platform) => {
        const summary = summarizeConnection(platform, connections[platform], agentId)
        const mine = agentConnectionsOf(connections, platform)
        // A pending link does not make a platform connected, a connection beside it does.
        return {platform, summary, mine, connected: summary.action === "manage" || mine.length > 0}
    })
    rows.sort((a, b) => Number(b.connected) - Number(a.connected))

    // A connected row opens what the agent has there, not the setup of a pending link.
    const openPlatform = ({platform, mine}: (typeof rows)[number]) => {
        if (mine.length > 1) openRoute({view: "platform", platform})
        else if (mine[0])
            openRoute({view: "manage", platform, connectionId: mine[0].connectionId ?? null})
        else open(platform)
    }
    const retry = async () => {
        if (!actions) return
        setRetrying(true)
        try {
            await actions.reload()
        } catch {
            // The host keeps the error until a reload succeeds.
        } finally {
            setRetrying(false)
        }
    }

    const stateOf = ({platform, summary, mine}: (typeof rows)[number]): ListRowEnd => {
        const states = mine.map((connection) => ({
            connection,
            ...summarizeConnection(platform, connection, agentId),
        }))
        const broken =
            states.find((state) => state.needsAttention) ??
            (summary.needsAttention ? summary : undefined)
        if (broken) return warning(t("common.needsAttention"), broken.sub)
        const [only] = mine
        if (mine.length > 1)
            return {
                kind: "value",
                text: mine.map((c) => connectionLabel(c, hostedHandle)).join(", "),
            }
        if (only)
            return {
                kind: "value",
                text: only.agentOff ? channelSharingCopy.off : botHandle(only, hostedHandle),
            }
        const connection = connections[platform]
        if (!connection) return {kind: "value", text: t("common.notConnected")}
        return connection.status === "pending"
            ? warning(t("common.pending"), summary.sub)
            : {kind: "value", text: summary.sub}
    }
    const platformRow = (row: (typeof rows)[number]) => (
        <ListRow
            key={row.platform}
            focusKey={row.platform}
            mark={<IconTile>{platformLogo(row.platform)}</IconTile>}
            title={platformLabel(row.platform)}
            tooltip={row.mine.length ? row.summary.sub : undefined}
            end={stateOf(row)}
            onPick={() => openPlatform(row)}
        />
    )

    return (
        <PaneBody>
            {loadError ? (
                <Banner
                    tone="warning"
                    actions={[
                        {
                            label: t("common.retry"),
                            busy: retrying,
                            onSelect: () => void retry(),
                        },
                    ]}
                >
                    {loadError}
                </Banner>
            ) : null}
            <ListGroup
                aria-label={t("channels.page.title")}
                foldKey={loading ? "loading" : "channels"}
            >
                {rows.map((row, index) =>
                    row.connected || (!loading && !loadError) ? (
                        platformRow(row)
                    ) : loading ? (
                        <ListRowSkeleton key={row.platform} index={index} />
                    ) : null,
                )}
                {/* API and Embed need no channel read: they stay while it loads or fails. */}
                {api ? (
                    <ListRow
                        key="api"
                        focusKey="api"
                        mark={
                            <IconTile>
                                <CodeIcon />
                            </IconTile>
                        }
                        title="API"
                        end={{kind: "value", text: t("agentPages.channels.alwaysOn")}}
                        onPick={() => openRoute({view: "api"})}
                    />
                ) : null}
                {embed ? (
                    <ListRow
                        key="embed"
                        focusKey="embed"
                        mark={
                            <IconTile>
                                <ChatCircleTextIcon />
                            </IconTile>
                        }
                        title={t("channels.hub.embed")}
                        end={
                            embedNames && {
                                kind: "value",
                                text: embedNames.join(", ") || t("agentPages.channels.notSetUp"),
                            }
                        }
                        onPick={() => openRoute({view: "embed", connectionId: null})}
                    />
                ) : null}
            </ListGroup>
        </PaneBody>
    )
}

const warning = (label: string, tooltip: string): ListRowEnd => ({
    kind: "badge",
    badge: {kind: "status", tone: "warning", label, tooltip},
})

/** A manage view or connect steps, in place of the list, under "Channels / {title}". */
const OpenChannelView = ({
    title,
    onClose,
    onBack,
    page,
    children,
}: ChannelsPanelRenderProps & {page: boolean}) => {
    const t = useT(channelsPageCatalog)
    const [footer, setFooter] = useState<HTMLElement | null>(null)
    const phone = useIsPhone()
    const back = onBack ?? onClose
    // The phone page has no pane around it: a sheet covers the screen, with the same back (M13).
    if (page && phone)
        return (
            <Sheet open onOpenChange={(open) => (open ? undefined : back())}>
                <SheetContent
                    side="right"
                    aria-describedby={undefined}
                    // The sheet is outside the page, so it names the phone sizes for its parts.
                    data-part-size="phone"
                    className="inset-0 w-full max-w-none rounded-none bg-background pt-[env(safe-area-inset-top)] shadow-none sm:max-w-none"
                    data-testid="agent-channels-open-view-phone"
                >
                    <SheetTitle className="sr-only">{title}</SheetTitle>
                    <PhoneScreenHeader
                        title={title}
                        backTitle={onBack ? undefined : t("channels.page.title")}
                        onBack={back}
                    />
                    <PaneFooterSlotContext.Provider value={footer}>
                        <div className="min-h-0 flex-1 overflow-y-auto p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
                            {children}
                        </div>
                    </PaneFooterSlotContext.Provider>
                    <div ref={setFooter} className="shrink-0" />
                </SheetContent>
            </Sheet>
        )
    return (
        <PaneInnerView
            crumbs={[
                {
                    key: "channels",
                    title: {kind: "text", text: t("channels.page.title")},
                    onSelect: onClose,
                },
                {key: "view", title: {kind: "text", text: title}},
            ]}
            onBack={back}
        >
            <PaneBody>
                <div data-testid="agent-channels-open-view">{children}</div>
            </PaneBody>
        </PaneInnerView>
    )
}
