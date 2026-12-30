import {formatDate, createT, type CatalogKey} from "@agenta/i18n"
import channelsLabelsCatalog from "@agenta/i18n/catalogs/channels.labels"
import channelsStatusCatalog from "@agenta/i18n/catalogs/channels.status"
import {downloadBlob} from "@agenta/shared/utils"

import {channelSharingCopy} from "./sharingCopy"
import type {
    ChannelConnection,
    ChannelConnections,
    ChannelPlatform,
    ChannelScope,
    ChannelSetupDocument,
    ChannelSetupField,
    ChannelsActions,
    ChannelSetupInfo,
    ChannelToolSettings,
    PlacePlatform,
} from "./types"

const t = createT(channelsLabelsCatalog, channelsStatusCatalog)

/** A multi-line row built on Button: left-aligned, wrapping, sized by its content. */
export const ROW_BUTTON = "h-auto justify-start whitespace-normal text-left"

/** A group heading inside a channel view, the same as the list's group heading. */
export const SECTION_LABEL = "text-label font-medium text-muted-foreground"

/** A block or step title inside a channel view, the same as a kit Field label. */
export const BLOCK_TITLE = "text-label font-medium text-foreground"

/** Every platform the product shows, in the order the Channels card lists them.
 *  "linear" is ready but hidden: add it after "teams" to turn it on everywhere. */
export const CHANNEL_PLATFORMS: ChannelPlatform[] = [
    "slack",
    "telegram",
    "whatsapp",
    "discord",
    "teams",
]

/** The platforms whose check accepts any one new secret. The others need the first one. */
const ANY_SECRET_PLATFORMS: ReadonlySet<string> = new Set(["linear"])

/** Whether the filled fields are enough to save new secrets. A connection the platform
 *  refused needs its first secret on every platform. */
export const canSaveSecrets = (
    connection: ChannelConnection,
    fields: ChannelSetupField[],
    isFilled: (field: ChannelSetupField) => boolean,
): boolean =>
    acceptsAnySecret(connection)
        ? fields.some(isFilled)
        : fields.every((field, index) => index > 0 || !field.required || isFilled(field))

export const acceptsAnySecret = ({platform, status}: ChannelConnection): boolean =>
    status !== "revoked" && ANY_SECRET_PLATFORMS.has(platform)

/** The platforms where the user still has a step to do after a disconnect. */
const DISCONNECT_NOTICE_PLATFORMS: ReadonlySet<string> = new Set(["linear"])

export const showsDisconnectNotice = (platform: ChannelPlatform): boolean =>
    DISCONNECT_NOTICE_PLATFORMS.has(platform)

const PLATFORM_LABELS: Record<ChannelPlatform, string> = {
    slack: "Slack",
    telegram: "Telegram",
    whatsapp: "WhatsApp",
    discord: "Discord",
    teams: "Microsoft Teams",
    linear: "Linear",
}

export const platformLabel = (platform: ChannelPlatform): string => PLATFORM_LABELS[platform]

/** Whether a connection is an app in a workspace (Slack, Linear), not a bot or a number. */
export const isWorkspacePlatform = (platform: ChannelPlatform): boolean =>
    platform === "slack" || platform === "linear"

type HelperTextKey = CatalogKey<typeof channelsLabelsCatalog | typeof channelsStatusCatalog>

/** The row subtitle of a platform with no connection. */
const NOT_CONNECTED_SUBS: Record<ChannelPlatform, HelperTextKey> = {
    slack: "channels.status.slackIdle",
    telegram: "channels.status.telegramIdle",
    whatsapp: "channels.status.whatsappIdle",
    discord: "channels.status.discordIdle",
    teams: "channels.status.teamsIdle",
    linear: "channels.status.linearIdle",
}

/** The row subtitle of a revoked connection: what the platform did, and what to do. */
const REVOKED_SUBS: Record<ChannelPlatform, HelperTextKey> = {
    slack: "channels.status.appUninstalled",
    telegram: "channels.status.botTokenRevokedUpdate",
    whatsapp: "channels.status.accessTokenRejectedUpdate",
    discord: "channels.status.botTokenRevokedUpdate",
    teams: "channels.status.clientSecretRejectedUpdate",
    linear: "channels.status.linearRefusedUpdate",
}

/** The short revoked text of a connection's line in a list. */
const REVOKED_DETAILS: Record<ChannelPlatform, HelperTextKey> = {
    slack: "channels.status.appUninstalled",
    telegram: "channels.status.botTokenRevoked",
    whatsapp: "channels.status.accessTokenRejected",
    discord: "channels.status.botTokenRevoked",
    teams: "channels.status.clientSecretRejected",
    linear: "channels.status.linearRefused",
}

/** A count of a platform's shared places. A Teams place is a team channel or a group chat. */
const PLACE_COUNTS: Record<PlacePlatform, HelperTextKey> = {
    slack: "channels.labels.channelCount",
    telegram: "channels.labels.groupCount",
    whatsapp: "channels.labels.groupCount",
    discord: "channels.labels.channelCount",
    teams: "channels.labels.chatCount",
}

export const placeCount = (platform: PlacePlatform, count: number): string =>
    t(PLACE_COUNTS[platform], {count})

/** Whether the platform has channels (Slack, Discord, Teams) rather than only groups. Teams also
 *  has group chats, so its place words come from `placeCount` and the Teams copy. */
export const hasChannels = (platform: ChannelPlatform): boolean =>
    platform === "slack" || platform === "discord" || platform === "teams"

/** How a connection's install is described: the shared Agenta one, or the customer's own. */
export const installKindLabel = (connection: ChannelConnection): string => {
    if (connection.kind === "hosted") return t("channels.labels.agentaHosted")
    if (isWorkspacePlatform(connection.platform)) return t("channels.labels.yourOwnApp")
    return connection.platform === "whatsapp"
        ? t("channels.labels.yourOwnNumber")
        : t("channels.labels.yourOwnBot")
}

/** The handle shown for a connection: the shared Agenta bot, or the customer's own. */
export const botHandle = (connection: ChannelConnection, hostedHandle = "@agenta"): string => {
    if (connection.handle) return connection.handle
    if (connection.kind === "hosted") return hostedHandle
    // A Slack app installed before bot names were stored has only its app id to go by.
    if (connection.platform === "slack") {
        return connection.appId
            ? t("channels.labels.slackAppId", {appId: connection.appId})
            : t("channels.labels.yourSlackApp")
    }
    return connection.platform === "whatsapp"
        ? t("channels.labels.yourNumberLower")
        : t("channels.labels.yourBotLower")
}

/** How a connection was installed: the Agenta app or bot, or the customer's own. */
export const connectionKindLabel = (connection: ChannelConnection): string => {
    const app = isWorkspacePlatform(connection.platform)
    if (connection.kind === "hosted")
        return app ? t("channels.labels.agentaApp") : t("channels.labels.agentaBot")
    if (connection.platform === "whatsapp") return t("channels.labels.yourNumber")
    return app ? t("channels.labels.yourApp") : t("channels.labels.yourBot")
}

/** A date as "Sep 22, 2026", or null when missing or unparseable. */
export const formatConnectedOn = (iso: string | null | undefined): string | null => {
    if (!iso) return null
    const date = new Date(iso)
    if (Number.isNaN(date.getTime())) return null
    return formatDate(date, {day: "numeric", month: "short", year: "numeric"})
}

/**
 * Where a connection's agent answers, for the summary lines: whether it answers DMs, and in
 * how many channels (or groups). Without the agent's rules read, every place it is in counts.
 */
export const answeringPlaces = (connection: ChannelConnection): {dm: boolean; groups: number} => {
    const behavior = connection.behavior
    const inPlaces = connection.chats.filter((chat) => chat.type !== "dm").length
    if (!behavior) return {dm: true, groups: inPlaces}
    const groups = !behavior.group
        ? 0
        : behavior.spaceIds !== null
          ? behavior.spaceIds.length
          : inPlaces
    return {dm: behavior.dm, groups}
}

/** Where a live connection answers, as its line in a list says it: "DMs and 2 channels". */
const listPlaces = (platform: PlacePlatform, connection: ChannelConnection): string => {
    const {dm, groups} = answeringPlaces(connection)
    const places = groups ? placeCount(platform, groups) : ""
    if (dm) return groups ? t("channels.labels.dmsAndPlaces", {places}) : t("channels.labels.dms")
    return places || t("channels.labels.answersNowhere")
}

/** The same for the summary row of a platform: "2 channels + DMs". */
const summaryPlaces = (platform: PlacePlatform, connection: ChannelConnection): string => {
    const {dm, groups} = answeringPlaces(connection)
    const places = groups ? placeCount(platform, groups) : ""
    if (dm)
        return groups
            ? t("channels.status.placesAndDms", {places})
            : t("channels.labels.directMessages")
    return places || t("channels.labels.answersNowhere")
}

/** A connection's line in a list: its name, then how it was installed and where it answers. */
export const connectionRowText = (
    connection: ChannelConnection,
    hostedHandle = "@agenta",
): {title: string; detail: string} => {
    const {platform} = connection
    const app = isWorkspacePlatform(platform)
    // A workspace holds one Agenta app but may hold several of the customer's own.
    const title = !app
        ? botHandle(connection, hostedHandle)
        : connection.kind === "hosted"
          ? connection.workspaceName || botHandle(connection, hostedHandle)
          : connectionLabel(connection, hostedHandle)
    if (connection.status === "revoked") {
        return {title, detail: t(REVOKED_DETAILS[platform])}
    }
    const where = platform === "linear" ? "" : ` · ${listPlaces(platform, connection)}`
    const people = connection.audienceCount ?? 0
    const who = people
        ? ` · ${t(app ? "channels.labels.onlyPeople" : "channels.labels.onlyAccounts", {count: people})}`
        : ""
    return {title, detail: `${connectionKindLabel(connection)}${where}${who}`}
}

/** How one of several connections on a platform is told apart: its handle, and on Slack and
 * Linear the workspace it is installed in. */
export const connectionLabel = (
    connection: ChannelConnection,
    hostedHandle = "@agenta",
): string => {
    const handle = botHandle(connection, hostedHandle)
    return isWorkspacePlatform(connection.platform) && connection.workspaceName
        ? `${handle} · ${connection.workspaceName}`
        : handle
}

/**
 * The connection a Disconnect confirmation names: the bot or app, and on Slack the workspace,
 * so with several connections on one platform the question says which one goes. Falls back to
 * the platform when the connection has nothing of its own to be called by.
 */
export const disconnectSubject = (connection: ChannelConnection): string => {
    const platform = platformLabel(connection.platform)
    const own =
        connection.handle ??
        (connection.kind === "hosted"
            ? null
            : connection.platform === "slack" && connection.appId
              ? t("channels.labels.slackAppId", {appId: connection.appId})
              : null)
    const workspace = connection.platform === "slack" ? connection.workspaceName : null
    if (own && workspace) return t("channels.labels.inWorkspace", {subject: own, workspace})
    if (own) return own
    if (workspace) return t("channels.labels.inWorkspace", {subject: platform, workspace})
    return platform
}

/**
 * Every connection on a platform that answers as the agent whose page is open, the summarized
 * one first. A pending hosted link answers nowhere yet, so it is left out. Falls back to the
 * summarized connection alone when the host did not list them.
 */
export const agentConnectionsOf = (
    connections: ChannelConnections,
    platform: ChannelPlatform,
): ChannelConnection[] => {
    const primary = connections[platform]
    const all = connections.agentConnections?.[platform] ?? (primary ? [primary] : [])
    return all.filter((connection) => connection.status !== "pending")
}

/** The handle `/invite` takes in Slack: what Slack reported for the bot, else "@Agenta". */
export const slackInviteHandle = (connection: ChannelConnection): string =>
    connection.handle || "@Agenta"

/**
 * Where a connection points, relative to the agent whose page is open:
 * "here" = it answers as this agent; "elsewhere" = it answers as another agent;
 * "unassigned" = the connection has no answering agent yet (repairable with "connect here");
 * "unknown" = the host did not resolve the answering agent (treated like "here").
 */
export const connectionScope = (
    connection: ChannelConnection,
    agentId: string | undefined,
): ChannelScope => {
    if (!agentId || connection.agent === undefined) return "unknown"
    // Resolved, and no channel agent at all: the connection answers as nobody yet.
    if (connection.agent === null) return "unassigned"
    return connection.agent.id === agentId ? "here" : "elsewhere"
}

/** The display name of the agent a connection answers as, with a fallback. */
export const answeringAgentName = (connection: ChannelConnection): string =>
    connection.agent?.name?.trim() || t("channels.labels.anotherAgent")

export interface ChannelRowSummary {
    /** One-line status/description under the platform name. */
    sub: string
    /** Tailwind class for the subtitle colour. */
    subClass: string
    /** Tailwind class for the status dot, or "" when there is no dot (not connected). */
    dotClass: string
    connected: boolean
    needsAttention: boolean
    /** The row's trailing affordance: open the manage view, offer "connect here", or connect. */
    action: "manage" | "connect-here" | "connect"
}

/** Derive the channels-card row summary from a connection (or its absence). */
export const summarizeConnection = (
    platform: ChannelPlatform,
    connection: ChannelConnection | null,
    agentId?: string,
): ChannelRowSummary => {
    if (!connection) {
        return {
            sub: t(NOT_CONNECTED_SUBS[platform]),
            subClass: "text-muted-foreground",
            dotClass: "",
            connected: false,
            needsAttention: false,
            action: "connect",
        }
    }

    if (connection.status === "revoked") {
        return {
            sub: t(REVOKED_SUBS[platform]),
            subClass: "text-destructive",
            dotClass: "bg-destructive",
            connected: true,
            needsAttention: true,
            action: "manage",
        }
    }

    // The hosted link is minted before any chat taps Start. Nothing answers yet, so the row
    // leads back into the connect flow rather than into a manage view with nothing in it.
    if (connection.status === "pending") {
        return {
            sub: t("channels.status.pending"),
            subClass: "text-warning",
            dotClass: "bg-warning",
            connected: false,
            needsAttention: false,
            action: "connect",
        }
    }

    if (connectionScope(connection, agentId) === "unassigned") {
        return {
            sub: t("channels.status.unassigned"),
            subClass: "text-warning",
            dotClass: "bg-warning",
            connected: true,
            needsAttention: true,
            action: "connect-here",
        }
    }

    if (connectionScope(connection, agentId) === "elsewhere") {
        return {
            sub: t("channels.status.connectedTo", {agent: answeringAgentName(connection)}),
            subClass: "text-muted-foreground",
            dotClass: "bg-border-strong",
            connected: true,
            needsAttention: false,
            action: "connect-here",
        }
    }

    // Its binding is off (the agent was made private): connected, but nothing answers.
    if (connection.agentOff) {
        return {
            sub: channelSharingCopy.off,
            subClass: "text-muted-foreground",
            dotClass: "bg-border-strong",
            connected: true,
            needsAttention: false,
            action: "manage",
        }
    }

    const removed = connection.chats.filter((chat) => chat.removed).length
    if (removed > 0) {
        return {
            sub: t("channels.status.botRemoved", {count: removed}),
            subClass: "text-warning",
            dotClass: "bg-warning",
            connected: true,
            needsAttention: true,
            action: "manage",
        }
    }

    return {
        sub:
            platform === "linear"
                ? connectionLabel(connection)
                : `${botHandle(connection)} · ${summaryPlaces(platform, connection)}`,
        subClass: "text-muted-foreground",
        dotClass: "bg-success",
        connected: true,
        needsAttention: false,
        action: "manage",
    }
}

export const hasAnyIssue = (connections: ChannelConnections): boolean =>
    CHANNEL_PLATFORMS.some((platform) => {
        const connection = connections[platform]
        return (
            !!connection &&
            (connection.status === "revoked" ||
                connection.agent === null ||
                connection.chats.some((chat) => chat.removed))
        )
    })

/** How many connections answer as an agent and are live. */
export const liveCountOf = (connections: ChannelConnections, agentId: string): number =>
    (connections.allConnections ?? []).filter(
        (c) => c.agent?.id === agentId && c.status === "connected" && !c.agentOff,
    ).length

/** The channel tool settings of a bot that never saved any. */
export const DEFAULT_TOOL_SETTINGS: ChannelToolSettings = {
    canPostOutsideConversation: true,
    readableSpaceKeys: null,
}

/** Nothing connected on any platform. */
export const EMPTY_CONNECTIONS: ChannelConnections = {
    slack: null,
    telegram: null,
    whatsapp: null,
    discord: null,
    teams: null,
    linear: null,
}

export const DIRECT_MESSAGES_CHAT = {name: "Direct messages", type: "dm" as const}

/** Slack's manifest limits (docs.slack.dev/reference/app-manifest); the backend enforces them too. */
export const SLACK_APP_NAME_MAX = 35
export const SLACK_BOT_HANDLE_MAX = 80
export const SLACK_APP_DESCRIPTION_MAX = 140

/** Keep only the characters Slack allows in a bot handle. Case is kept, so the handle reads like
 * the name it came from. */
export const slackHandleFrom = (value: string): string =>
    value.replace(/[^A-Za-z0-9._-]/g, "").slice(0, SLACK_BOT_HANDLE_MAX)

/** The name, handle and description a new Slack app starts with, from the agent it answers as. */
export const defaultSlackIdentity = (agentName: string, agentDescription?: string | null) => {
    const name = agentName.trim().slice(0, SLACK_APP_NAME_MAX).trim()
    const description = (agentDescription ?? "").replace(/\s+/g, " ").trim()
    return {
        name,
        handle: slackHandleFrom(name),
        description: (description || `Talk to ${name || "your agent"} in Slack.`)
            .slice(0, SLACK_APP_DESCRIPTION_MAX)
            .trim(),
    }
}

/** What the Linear setup screen reads from the setup document: the prefilled form, the name the
 *  app gets there, and the address Linear would send messages to. */
export const linearSetupOf = ({manifest, link}: ChannelSetupInfo) => {
    const {oauth, webhook} = JSON.parse(manifest ?? "{}") as {
        oauth?: {client_name?: string}
        webhook?: {url?: string}
    }
    return {
        link: link ?? null,
        appName: oauth?.client_name ?? null,
        address: webhook?.url ? new URL(webhook.url).origin : "",
    }
}

/** A readable message from a rejected action, for the UI's error states. */
export const errorMessage = (error: unknown, fallback: string): string => {
    if (error instanceof Error && error.message.trim()) return error.message
    if (typeof error === "string" && error.trim()) return error
    return fallback
}

/**
 * Actions that do nothing but resolve, for previews (Storybook) and for hosts that have not
 * wired a platform yet. Every mutation leaves the connections unchanged.
 */
export const NOOP_ACTIONS: ChannelsActions = {
    reload: async () => EMPTY_CONNECTIONS,
    loadSetup: async () => ({manifest: null, fields: [], hostedAvailable: true}),
    connectHostedTelegram: async () => {
        throw new Error(t("channels.labels.hostedTelegramPreview"))
    },
    countHostedTelegramBindings: async () => 0,
    hostedSlackInstallUrl: async () => null,
    discordInviteUrl: async () => null,
    teamsAppPackage: async () => null,
    connectCustom: async () => null,
    connectHere: async () => {},
    disconnect: async () => null,
    turnOn: async () => {},
    listSpaces: async () => [],
    discoverSpaces: async () => [],
    addSpace: async () => {},
    readBehavior: async () => ({dm: true, group: true, spaceIds: null}),
    writeBehavior: async () => {},
    readAudience: async () => [],
    writeAudience: async () => {},
    queryPeople: async () => ({people: [], directory: {state: "unavailable", updatedAt: null}}),
    refreshPeople: async () => ({state: "unavailable", updatedAt: null}),
    updateCredentials: async () => {},
    readToolSettings: async () => DEFAULT_TOOL_SETTINGS,
    writeToolSettings: async () => {},
    listReadableChannels: async () => [],
}

/** The field's declared pattern error when a non-empty value does not match it. */
export const fieldPatternError = (field: ChannelSetupField, value: string): string | null => {
    const trimmed = value.trim()
    if (!field.pattern || !trimmed) return null
    let matches = true
    try {
        matches = new RegExp(field.pattern).test(trimmed)
    } catch {
        // An unparseable pattern is the backend's to enforce; never block the form on it.
        return null
    }
    return matches
        ? null
        : field.patternError || t("channels.labels.fieldInvalid", {label: field.label})
}

/**
 * Whether a connection is live for the agent whose page is open: connected (not pending,
 * not revoked) and answering as this agent.
 */
export const isLiveForAgent = (
    connection: ChannelConnection | null | undefined,
    agentId: string | undefined,
): boolean => {
    if (!connection || connection.status !== "connected" || connection.agentOff) return false
    const scope = connectionScope(connection, agentId)
    return scope === "here" || scope === "unknown"
}

/** The bytes of a base64 string, decoded with the browser's own `atob`. */
export const base64Bytes = (content: string): Uint8Array<ArrayBuffer> => {
    const binary = atob(content.replace(/\s+/g, ""))
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
    return bytes
}

/** Save a `zip` setup document as a file. Returns false when the document has no content. */
export const downloadSetupDocument = (document: ChannelSetupDocument): boolean => {
    if (document.format !== "zip" || !document.content) return false
    downloadBlob([base64Bytes(document.content)], document.filename || "app.zip", "application/zip")
    return true
}

/** Ids typed as a list: split on ASCII, full-width and Japanese/Chinese list commas. */
export const splitIdList = (text: string): string[] =>
    text
        .split(/[,，、]/)
        .map((value) => value.trim())
        .filter(Boolean)

/** Turns `\uXXXX` escapes into the characters, keeping the ones JSON must escape. */
export const unescapeUnicode = (text: string): string =>
    text.replace(
        /(?<!\\)((?:\\\\)*)\\u([0-9a-fA-F]{4})/g,
        (match, slashes: string, hex: string) => {
            const code = parseInt(hex, 16)
            if (code < 0x20 || code === 0x22 || code === 0x5c) return match
            return slashes + String.fromCharCode(code)
        },
    )
