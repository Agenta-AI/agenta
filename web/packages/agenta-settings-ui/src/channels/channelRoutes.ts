import {agentConnectionsOf} from "./helpers"
import type {
    ChannelConnection,
    ChannelConnections,
    ChannelInstallMode,
    ChannelPlatform,
} from "./types"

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

/** One key per distinct view, so a change of view (not a re-render) animates. */
export const routeKey = (route: ChannelsRoute, depth: number): string => {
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

const poolOf = (connections: ChannelConnections, platform: ChannelPlatform) =>
    [
        ...(connections.allConnections ?? []),
        ...agentConnectionsOf(connections, platform),
        connections[platform],
    ].filter((c): c is ChannelConnection => c?.platform === platform)

export const findConnection = (
    connections: ChannelConnections,
    platform: ChannelPlatform,
    connectionId: string | null,
): ChannelConnection | null =>
    connectionId
        ? (poolOf(connections, platform).find((c) => c.connectionId === connectionId) ?? null)
        : connections[platform]

const knownIds = (connections: ChannelConnections, platform: ChannelPlatform): string[] =>
    poolOf(connections, platform).flatMap((c) =>
        c.connectionId && c.status === "connected" ? [c.connectionId] : [],
    )

export const connectRoute = (
    connections: ChannelConnections,
    platform: ChannelPlatform,
    mode?: ChannelInstallMode,
    connectionId?: string,
): ChannelsRoute => {
    // One Agenta bot answers as one agent, so a second Telegram bot is the agent's own.
    const hostedHere =
        platform === "telegram" &&
        agentConnectionsOf(connections, platform).some((c) => c.kind === "hosted")
    return {
        view: "connect",
        platform,
        mode: mode ?? (hostedHere ? "custom" : "hosted"),
        known: knownIds(connections, platform),
        connectionId,
    }
}

/** Where a platform opens: connect when nothing answers, else its list or its one connection. */
export const entryRoute = (
    connections: ChannelConnections,
    platform: ChannelPlatform,
): ChannelsRoute => {
    const primary = connections[platform]
    if (!primary || primary.status === "pending") {
        return connectRoute(connections, platform, "hosted")
    }
    if (agentConnectionsOf(connections, platform).length > 1) return {view: "platform", platform}
    return {view: "manage", platform, connectionId: primary.connectionId ?? null}
}

/** Another agent's platform: its list, or connect when it has none there. */
export const platformRouteFor = (
    connections: ChannelConnections,
    agentId: string,
    platform: ChannelPlatform,
): ChannelsRoute => {
    const theirs = connections.allConnections?.filter(
        (c) => c.platform === platform && c.agent?.id === agentId && c.status !== "pending",
    )
    return theirs?.length === 0
        ? {view: "connect", platform, mode: "hosted", known: knownIds(connections, platform)}
        : {view: "platform", platform}
}
