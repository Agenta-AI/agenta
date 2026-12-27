import {useState} from "react"

import {useT} from "@agenta/i18n"
import agentChannelsCatalog from "@agenta/i18n/catalogs/agentPages.channels"
import channelsPageCatalog from "@agenta/i18n/catalogs/channels.page"
import channelsPanelCatalog from "@agenta/i18n/catalogs/channels.panel"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {
    IconTile,
    ListGroup,
    ListRow,
    ListRowSkeleton,
    LoadErrorBanner,
    type ListRowEnd,
} from "@agenta/ui/composed"
import {ChatCircleTextIcon, CodeIcon} from "@phosphor-icons/react"

import {
    agentConnectionsOf,
    CHANNEL_PLATFORMS,
    channelHandle,
    connectionLabel,
    platformLabel,
    summarizeConnection,
} from "./helpers"
import {platformLogo} from "./icons"
import {channelSharingCopy} from "./sharingCopy"
import type {ChannelConnection, ChannelConnections, ChannelPlatform} from "./types"

export interface ChannelListProps {
    agentId?: string
    connections: ChannelConnections
    /** The first read runs. */
    loading: boolean
    loadError: string | null
    onRetry: () => Promise<unknown>
    hostedHandle?: string
    /** The names of the agent's embeds; undefined while they are not known. */
    embedNames?: readonly string[]
    /** A platform with no connection of this agent: its connect steps, or whose it is. */
    onOpenPlatform: (platform: ChannelPlatform) => void
    onOpenConnection: (platform: ChannelPlatform, connectionId: string | null) => void
    /** Without them the list has no API and no Embed row. */
    onOpenApi?: () => void
    onOpenEmbed?: () => void
}

/** Where the agent answers: the connected channels, then the others. A row opens its view. */
export const ChannelList = ({
    agentId,
    connections,
    loading,
    loadError,
    onRetry,
    hostedHandle,
    embedNames = [],
    onOpenPlatform,
    onOpenConnection,
    onOpenApi,
    onOpenEmbed,
}: ChannelListProps) => {
    const t = useT(agentChannelsCatalog, channelsPageCatalog, channelsPanelCatalog, commonCatalog)
    const [retrying, setRetrying] = useState(false)
    const retry = async () => {
        setRetrying(true)
        try {
            await onRetry()
        } catch {
            // The host keeps the error until a read succeeds.
        } finally {
            setRetrying(false)
        }
    }

    /** The end of a connection's row: what is wrong with it, or how people find it. */
    const endOf = (connection: ChannelConnection, siblings: ChannelConnection[]): ListRowEnd => {
        const {needsAttention, action, sub} = summarizeConnection(
            connection.platform,
            connection,
            agentId,
        )
        if (needsAttention) return warning(t("common.needsAttention"), sub)
        if (connection.status === "pending") return warning(t("common.pending"), sub)
        if (action === "connect-here") return {kind: "value", text: sub}
        if (connection.agentOff) return {kind: "value", text: channelSharingCopy.off}
        const handle = channelHandle(connection, hostedHandle)
        const shared = siblings.some(
            (other) => other !== connection && channelHandle(other, hostedHandle) === handle,
        )
        return {kind: "value", text: shared ? connectionLabel(connection, hostedHandle) : handle}
    }

    const connected = CHANNEL_PLATFORMS.flatMap((platform) => {
        const mine = agentConnectionsOf(connections, platform)
        const primary = connections[platform]
        return (mine.length ? mine : primary ? [primary] : []).map((connection, index) => (
            <ListRow
                key={`${platform}-${connection.connectionId ?? index}`}
                focusKey={`${platform}-${connection.connectionId ?? index}`}
                mark={<IconTile>{platformLogo(platform)}</IconTile>}
                title={platformLabel(platform)}
                tooltip={summarizeConnection(platform, connection, agentId).sub}
                end={endOf(connection, mine)}
                onPick={() =>
                    mine.length
                        ? onOpenConnection(platform, connection.connectionId ?? null)
                        : onOpenPlatform(platform)
                }
            />
        ))
    })
    // A failed first read says nothing about the platforms that are not in the list.
    const read = Boolean(connections.allConnections) || connected.length > 0
    const notConnected = CHANNEL_PLATFORMS.filter(
        (platform) => !connections[platform] && !agentConnectionsOf(connections, platform).length,
    ).map((platform) => (
        <ListRow
            key={platform}
            focusKey={platform}
            mark={<IconTile>{platformLogo(platform)}</IconTile>}
            title={platformLabel(platform)}
            onPick={() => onOpenPlatform(platform)}
        />
    ))

    // API and Embed need no channel read: they stay while it runs or fails.
    const apiRow = onOpenApi ? (
        <ListRow
            key="api"
            focusKey="api"
            mark={
                <IconTile>
                    <CodeIcon />
                </IconTile>
            }
            title={t("channels.panel.api")}
            end={{kind: "value", text: t("agentPages.channels.alwaysOn")}}
            onPick={onOpenApi}
        />
    ) : null
    const embedRow = onOpenEmbed ? (
        <ListRow
            key="embed"
            focusKey="embed"
            mark={
                <IconTile>
                    <ChatCircleTextIcon />
                </IconTile>
            }
            title={t("channels.panel.embed")}
            end={embedNames.length ? {kind: "value", text: embedNames.join(", ")} : undefined}
            onPick={onOpenEmbed}
        />
    ) : null

    const firstRead = loading && !read && !loadError
    return (
        <div className="flex min-w-0 flex-col gap-4" data-testid="channels-list">
            {loadError ? (
                <LoadErrorBanner
                    tone="warning"
                    text={loadError}
                    retrying={retrying}
                    onRetry={() => void retry()}
                />
            ) : null}
            <ListGroup
                {...(firstRead
                    ? {"aria-label": t("channels.page.title"), foldKey: "loading"}
                    : {label: {children: t("common.connected")}, foldKey: "channels"})}
            >
                {firstRead
                    ? CHANNEL_PLATFORMS.map((platform, index) => (
                          <ListRowSkeleton key={platform} index={index} />
                      ))
                    : connected}
                {!firstRead && embedNames.length ? embedRow : null}
                {apiRow}
                {firstRead ? embedRow : null}
            </ListGroup>
            <ListGroup
                label={{children: t("common.notConnected")}}
                foldKey={firstRead ? "loading" : "channels"}
            >
                {firstRead || !read ? null : notConnected}
                {firstRead || embedNames.length ? null : embedRow}
            </ListGroup>
        </div>
    )
}

const warning = (label: string, tooltip: string): ListRowEnd => ({
    kind: "badge",
    badge: {kind: "status", tone: "warning", label, tooltip},
})
