/**
 * Channels — the domain shapes the connect UI works with.
 *
 * The host maps backend rows (connections, channel agents, setup declarations) to these
 * shapes and supplies the actions in `ChannelsActions`. The components never call an
 * api-client themselves, so the same UI runs on desktop, on /m, and in Storybook.
 */

export type ChannelPlatform = "slack" | "telegram" | "whatsapp" | "discord" | "teams" | "linear"

/** The platforms with places to choose from. A Linear connection has no place rules. */
export type PlacePlatform = Exclude<ChannelPlatform, "linear">

/** hosted = Agenta-owned app/bot (one click, the default); custom = the customer's own app/bot. */
export type ChannelInstallMode = "hosted" | "custom"

/** pending = the hosted connection exists but no chat has completed the link yet. */
export type ChannelStatus = "connected" | "revoked" | "pending"

export type ChannelChatType = "channel" | "group" | "dm"

/** Whether the agent answers direct messages / group chats. Both default to allow. */
export type ChannelBehavior = "allow" | "deny"

export interface ChannelChat {
    name: string
    type: ChannelChatType
    /** The bot was removed from this chat on the platform side — needs a re-add. */
    removed?: boolean
}

/** The backend's space kinds: a 1:1 chat, a group, and a thread-bearing room (a Slack channel). */
export type ChannelSpaceKind = "private" | "group" | "topic"

/** One place a connection answers in, as the backend stores it. */
export interface ChannelSpace {
    id: string
    kind: ChannelSpaceKind
    /** The display name; "Direct messages" for a private chat. */
    name: string
    /** The platform's id for the place (a Slack channel id, a Telegram chat id), when known. */
    externalId?: string | null
    /** True when the backend stored no name, e.g. a place first seen through a message; `name`
     * is then a stand-in built from `externalId` that a discovered name should replace. */
    unnamed?: boolean
    /** The space key (a uuid) the channel tool settings name this place by. */
    externalKey?: string | null
}

/**
 * Whether the bot is in a discovered place: already a member, joins when the place is
 * added, or needs a member to invite it on the platform.
 */
export type ChannelSpaceMembership = "member" | "joinable" | "invite_required"

/** A place the connected app can see but that has no space row yet. */
export interface ChannelSpaceCandidate {
    kind: ChannelSpaceKind
    /** The platform-side address; passed straight back to `addSpace`. */
    externalLocator: Record<string, unknown>
    displayName: string
    /** True when a space row already backs it, so adding it again would be a no-op. */
    isConfigured: boolean
    /** Null when the platform does not report membership. */
    membership: ChannelSpaceMembership | null
    /** The space key the place has or will have, when the backend reports it. */
    externalKey?: string | null
}

/**
 * What the agent's channel tools may do through this bot. A bot stored before these settings
 * existed reads as the defaults: posting on, every channel the bot is in readable.
 */
export interface ChannelToolSettings {
    /** The agent may post to a channel other than the conversation that woke it. */
    canPostOutsideConversation: boolean
    /** Space keys read and search may cover. Null = every channel the bot is in; [] = none. */
    readableSpaceKeys: string[] | null
}

/** A channel the "Only these channels" checklist offers: one the bot is in. */
export interface ChannelReadableChannel {
    /** The space key stored in `ChannelToolSettings.readableSpaceKeys`. */
    key: string
    name: string
    kind: ChannelSpaceKind
}

/**
 * Where the agent answers: the two behavior switches and the Advanced "Channels it answers
 * in" choice, as the agent's grants express them.
 *
 * An agent with no grant at all answers everywhere; once any grant exists, a place no rule
 * names is refused, and any deny wins. Both switches on with every channel is "no grant".
 */
export interface ChannelBehaviorState {
    /** The agent answers a direct message. */
    dm: boolean
    /** The agent answers in a group chat (and, on Slack, in a channel). */
    group: boolean
    /** The channels it answers in: null for every channel the bot is in, else the space ids
     *  it answers in ([] answers in none). Group DMs count as channels. */
    spaceIds: string[] | null
}

/** One person on the agent's "Who can message it" list. The name and email are only for
 *  display; the bot compares the platform user id. */
export interface ChannelAudiencePerson {
    id: string
    name: string | null
    email: string | null
}

/** A person the people picker found. */
export interface ChannelPerson extends ChannelAudiencePerson {
    username: string | null
    isGuest: boolean
    isBot: boolean
    isDeleted: boolean
    /** Where the picker found them: they wrote to the bot, the workspace list, or an email. */
    source: "recent_senders" | "directory" | "email_lookup" | null
}

/** The cached workspace people list behind the picker (Slack only). */
export interface ChannelPeopleDirectory {
    /** "failed": the platform refused the last load (an app installed without the scope). */
    state: "ready" | "loading" | "failed" | "unavailable"
    /** When the cached list was loaded, ISO 8601. */
    updatedAt: string | null
}

export interface ChannelPeopleResult {
    people: ChannelPerson[]
    directory: ChannelPeopleDirectory
}

/** The agent a connection answers as. `name` is null when the host could not resolve it. */
export interface ChannelAnsweringAgent {
    id: string
    name: string | null
}

/** An agent the panel can switch to. */
export interface ChannelsPanelAgent {
    id: string
    name: string
}

export interface ChannelConnection {
    /** Backend connection id, so the host can archive or retarget it. */
    connectionId?: string
    platform: ChannelPlatform
    kind: ChannelInstallMode
    status: ChannelStatus
    dm: ChannelBehavior
    group: ChannelBehavior
    chats: ChannelChat[]
    /** Which agent answers on this connection. Undefined when the host has not resolved it. */
    agent?: ChannelAnsweringAgent | null
    /** True when the binding that answers on this connection is turned off. The connection
     *  itself stays connected. */
    agentOff?: boolean
    /** When the connection was made, ISO 8601. */
    connectedAt?: string | null
    /** The bot/app handle this connection uses, e.g. "@newagentabot"; null when unknown. */
    handle?: string | null
    /** The Slack or Linear workspace the app is installed in, as the platform reported it;
     *  null when unknown. */
    workspaceName?: string | null
    /** The Slack app's id (A0…); tells two apps apart when neither stored a bot name. */
    appId?: string | null
    /** Where the answering agent answers, when the host read it. */
    behavior?: ChannelBehaviorState
    /** How many people the answering agent answers; 0 is everyone. */
    audienceCount?: number
    /** WhatsApp only: the callback URL and verify token to paste into Meta's App Dashboard. */
    webhookUrl?: string | null
    webhookVerifyToken?: string | null
    /** Linear only: the app's OAuth client ID. */
    clientId?: string | null
    /** Linear only: the workspace's part of its address, after `linear.app/`. */
    linearUrlKey?: string | null
}

/**
 * The project's connections, one per platform. `null` means "not connected".
 *
 * `slack` / `telegram` / `whatsapp` / `discord` / `teams` / `linear` hold the connection each entry point summarizes. An agent may answer
 * through more than one connection on a platform (two Slack workspaces, two Telegram bots);
 * `agentConnections` lists every one of them, the summarized one included, so the manage
 * panel can show and disconnect each separately. Absent when the host did not resolve it.
 */
export interface ChannelConnections {
    slack: ChannelConnection | null
    telegram: ChannelConnection | null
    whatsapp: ChannelConnection | null
    discord: ChannelConnection | null
    teams: ChannelConnection | null
    linear: ChannelConnection | null
    agentConnections?: Record<ChannelPlatform, ChannelConnection[]>
    /** Every connection in the project, whichever agent it answers as. */
    allConnections?: ChannelConnection[]
}

/**
 * How a connection relates to the agent whose page is open. A channel connection is one
 * per project; it answers as one agent, and the agent page retargets it ("connect here").
 */
export type ChannelScope = "here" | "elsewhere" | "unassigned" | "unknown"

/** The one-time deep link the hosted Telegram bot binds a chat with. */
export interface HostedTelegramLink {
    url: string
    expiresInSeconds: number
    connectionId: string
}

/** A field the backend declares for a custom app/bot: rendered as-is, never hardcoded. */
export interface ChannelSetupField {
    name: string
    label: string
    secret: boolean
    required: boolean
    help?: string | null
    /** A regex the trimmed value must match; the backend enforces it too. */
    pattern?: string | null
    /** What to say when the value does not match `pattern`. */
    patternError?: string | null
}

/** How a custom app presents itself on the platform; the backend fits each value to its limits. */
export interface ChannelSetupIdentity {
    name?: string
    description?: string
    /** The name people mention the bot by, without the "@". */
    handle?: string
}

/** A setup document the backend builds for a platform. A `zip` document carries base64 bytes. */
export interface ChannelSetupDocument {
    format: string | null
    content: string | null
    filename: string | null
    link: string | null
}

/** What the backend declares for connecting a custom app/bot on a platform. */
export interface ChannelSetupInfo {
    /** The manifest (Slack, Linear) or null when the platform has none. */
    manifest: string | null
    /** Linear's "create app" form, filled in; null when Linear cannot reach this Agenta. */
    link?: string | null
    fields: ChannelSetupField[]
    /** True when this deployment offers the hosted (Agenta-owned) app/bot. */
    hostedAvailable: boolean
}

/**
 * The real actions the host wires to the backend. Every action rejects on failure with an
 * Error whose message is safe to show; the UI renders it and keeps the panel open.
 */
export interface ChannelsActions {
    /** Re-read the connections (with their answering agent) from the backend. */
    reload: () => Promise<ChannelConnections>
    /** Load the custom-app declaration (manifest + fields) for a platform. `identity` names
     * the app the manifest creates; the backend defaults whatever is left out. */
    loadSetup: (
        platform: ChannelPlatform,
        identity?: ChannelSetupIdentity,
    ) => Promise<ChannelSetupInfo>
    /** Mint the hosted-Telegram bind link; also ensures the project's hosted connection
     * and points it at the current agent. */
    connectHostedTelegram: () => Promise<HostedTelegramLink>
    /** How many chats a /start has bound to the hosted connection so far. */
    countHostedTelegramBindings: (connectionId: string) => Promise<number>
    /** The hosted Slack install URL (a browser redirect into Slack's OAuth), or null when
     * this deployment has no hosted Slack app. */
    hostedSlackInstallUrl: () => Promise<string | null>
    /** The link that adds a Discord bot to a server, from the connection's setup document;
     * null when the backend sends none. */
    discordInviteUrl: (connectionId: string) => Promise<string | null>
    /** The Teams app package of a connection, from its setup document; null when the backend
     * sends none. */
    teamsAppPackage: (connectionId: string) => Promise<ChannelSetupDocument | null>
    /** Create a custom-app connection from the declared field values, then point it at the
     * current agent. Resolves to the created connection, or null when the host has none. */
    connectCustom: (
        platform: ChannelPlatform,
        values: Record<string, string>,
    ) => Promise<ChannelConnection | null>
    /** Point an existing connection at the current agent ("connect here"). */
    connectHere: (platform: ChannelPlatform, connectionId: string) => Promise<void>
    /** Disconnect (archive) a connection. Resolves to what is left to do on the platform, for
     *  a platform that has such a step, else null. */
    disconnect: (platform: ChannelPlatform, connectionId: string) => Promise<string | null>
    /** Turn the binding that answers on this connection back on. */
    turnOn: (platform: ChannelPlatform, connectionId: string) => Promise<void>
    /** The places this connection already answers in. */
    listSpaces: (connectionId: string) => Promise<ChannelSpace[]>
    /** The places the connected app can see, for the "Add channel" picker. `memberOnly` lists
     * only the places the bot is in, which is much faster on a large Slack workspace. */
    discoverSpaces: (
        connectionId: string,
        options?: {memberOnly?: boolean},
    ) => Promise<ChannelSpaceCandidate[]>
    /** Turn a discovered candidate into a space the agent answers in. */
    addSpace: (connectionId: string, candidate: ChannelSpaceCandidate) => Promise<void>
    /** Read where the agent answers from its grants. */
    readBehavior: (platform: ChannelPlatform, connectionId: string) => Promise<ChannelBehaviorState>
    /** Write where the agent answers back as one rule set. */
    writeBehavior: (
        platform: ChannelPlatform,
        connectionId: string,
        next: ChannelBehaviorState,
    ) => Promise<void>
    /** The people the agent answers on this connection; empty means everyone. */
    readAudience: (connectionId: string) => Promise<ChannelAudiencePerson[]>
    /** Replace the people the agent answers; an empty list answers everyone. */
    writeAudience: (connectionId: string, people: ChannelAudiencePerson[]) => Promise<void>
    /** Search people for "Who can message it": people who wrote to the bot, the workspace
     *  list, and a full email. */
    queryPeople: (
        connectionId: string,
        text: string,
        ids?: string[],
    ) => Promise<ChannelPeopleResult>
    /** Reload the cached workspace people list. */
    refreshPeople: (connectionId: string) => Promise<ChannelPeopleDirectory>
    /** Replace the secrets of a custom app/bot (a rotated Telegram token, a new Slack pair).
     *  `reactivate` brings back a connection that is off because the platform refused the old ones. */
    updateCredentials: (
        connectionId: string,
        credentials: Record<string, string>,
        options: {reactivate: boolean},
    ) => Promise<void>
    /** Read the channel tool settings of the bot answering on this connection. */
    readToolSettings: (connectionId: string) => Promise<ChannelToolSettings>
    /** Replace the channel tool settings; nothing else on the bot changes. */
    writeToolSettings: (connectionId: string, next: ChannelToolSettings) => Promise<void>
    /** The channels the bot is in, for the "Only these channels" checklist. */
    listReadableChannels: (
        platform: ChannelPlatform,
        connectionId: string,
    ) => Promise<ChannelReadableChannel[]>
}
