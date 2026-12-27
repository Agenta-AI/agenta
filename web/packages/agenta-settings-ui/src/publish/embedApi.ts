import {createT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import publishCatalog from "@agenta/i18n/catalogs/publish"

import {
    answeringAgentRow,
    clientErrorMessage,
    asArray,
    asRecord,
    asString,
    pointConnectionAt,
    referencedAppId,
    rethrow,
    type ChannelsClientLike,
    type Row,
    type Scope,
} from "../channels/actions"

const t = createT(commonCatalog, publishCatalog)

// The widget's name is the connection's name, so session titles and the widget header agree.

export type EmbedClient = Pick<
    ChannelsClientLike,
    | "queryChannelConnections"
    | "queryChannelAgents"
    | "createChannelAgent"
    | "editChannelAgent"
    | "createChannelConnection"
    | "editChannelConnection"
    | "archiveChannelConnection"
> & {
    fetchChannelConnectionSetup(body: {connection_id: string}, scope?: Scope): Promise<unknown>
}

export type EmbedTheme = "system" | "light" | "dark"

export interface EmbedAppearance {
    avatarUrl: string
    greeting: string
    /** Up to four; empty ones are dropped on save. */
    starters: string[]
    theme: EmbedTheme
    /** A hex color, or empty for the default. */
    accent: string
}

export interface EmbedSettings {
    id: string
    name: string
    /** Only `origins` may embed the agent; off means any site. Stored as an empty origin list. */
    restricted: boolean
    /** One origin per line, as the owner typed them. Kept while `restricted` is off, never saved then. */
    origins: string
    appearance: EmbedAppearance
}

export interface Embed extends EmbedSettings {
    /** The public id in the widget URL. */
    embedId: string
}

export const MAX_STARTERS = 4

const asText = (value: unknown): string => asString(value) ?? ""

// The same check the API runs on create (an edit skips it, so it is repeated here).
const ORIGIN = /^https?:\/\/(\*\.)?[A-Za-z0-9.-]+(:[0-9]{1,5})?$/
export const HTTP_URL = /^https?:\/\//
export const ACCENT = /^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/

/** The typed domains as a list, or an error for the first one that is not a domain. */
export const parseOrigins = (text: string): {origins: string[]; error: string | null} => {
    const origins = text.split(/\s+/).filter(Boolean)
    if (!origins.length) return {origins, error: t("publish.domainsRequired")}
    const bad = origins.find((origin) => !ORIGIN.test(origin))
    return bad
        ? {
              origins,
              error: t("publish.domainInvalid", {domain: bad}),
          }
        : {origins, error: null}
}

/** An error for the domain list when the embed is restricted, or null. */
export const originsError = ({restricted, origins}: {restricted: boolean; origins: string}) =>
    restricted ? parseOrigins(origins).error : null

/** What `allowed_origins` stores: the typed list, or nothing for any site. */
const storedOrigins = ({restricted, origins}: {restricted: boolean; origins: string}) =>
    restricted ? origins : ""

/** The closed "Specific domains" section's value: "Any website" or "2 domains". */
export const domainsSummary = ({restricted, origins}: {restricted: boolean; origins: string}) =>
    restricted
        ? t("publish.domainCount", {count: parseOrigins(origins).origins.length})
        : t("publish.anyWebsite")

/** The closed "Appearance" section's value, such as "System theme, 2 starter prompts". */
export const appearanceSummary = ({theme, starters}: EmbedAppearance) => {
    const filled = starters.filter((starter) => starter.trim()).length
    const themeName = t(
        theme === "light" ? "common.light" : theme === "dark" ? "common.dark" : "common.system",
    )
    return filled
        ? t("publish.appearanceSummary", {theme: themeName, count: filled})
        : t("publish.appearanceSummaryNoStarters", {theme: themeName})
}

export interface EmbedErrors {
    domains: string | null
    avatar: string | null
    accent: string | null
}

export const NO_ERRORS: EmbedErrors = {domains: null, avatar: null, accent: null}

/** What the API or the widget would refuse, per field. */
export const embedErrors = (settings: EmbedSettings): EmbedErrors => {
    const accent = settings.appearance.accent.trim()
    const avatar = settings.appearance.avatarUrl.trim()
    return {
        domains: originsError(settings),
        avatar: avatar && !HTTP_URL.test(avatar) ? t("publish.avatarInvalid") : null,
        accent: accent && !ACCENT.test(accent) ? t("publish.accentInvalid") : null,
    }
}

export const mapEmbedRow = (row: Row): Embed | null => {
    const id = asText(row.id)
    const data = asRecord(row.data)
    const embedId = asText(asRecord(data.connection_locator).embed)
    if (!id || !embedId || row.deleted_at) return null
    const rawOrigins = data.allowed_origins
    const origins = Array.isArray(rawOrigins)
        ? rawOrigins.map(asText).filter(Boolean).join("\n")
        : asText(rawOrigins)
    const appearance = asRecord(data.appearance)
    const theme = appearance.theme
    return {
        id,
        embedId,
        name: asText(row.name),
        // The API's rule: only no value, blank text or [] means any site.
        restricted: Array.isArray(rawOrigins) ? rawOrigins.length > 0 : origins.trim() !== "",
        origins,
        appearance: {
            avatarUrl: asText(appearance.avatar_url),
            greeting: asText(appearance.greeting),
            starters: (Array.isArray(appearance.starters) ? appearance.starters : [])
                .map(asText)
                .slice(0, MAX_STARTERS),
            theme: theme === "light" || theme === "dark" ? theme : "system",
            accent: asText(appearance.accent),
        },
    }
}

/** The project's embeds that answer as this agent, oldest first. */
export const listAgentEmbeds = async (
    client: EmbedClient,
    scope: Scope,
    appId: string,
): Promise<Embed[]> => {
    const res = await client
        .queryChannelConnections({connection: {channel: "embed"}}, scope)
        .catch(rethrow(t("publish.loadEmbedsError")))
    const embeds = asArray(asRecord(res).connections).flatMap((row) => {
        const embed = asText(row.channel) === "embed" ? mapEmbedRow(row) : null
        return embed ? [embed] : []
    })
    const answering = await Promise.all(
        embeds.map(async (embed) => {
            const agents = await client
                .queryChannelAgents({agent: {connection_id: embed.id}}, scope)
                .catch(rethrow(t("publish.loadEmbedsError")))
            const row = answeringAgentRow(asArray(asRecord(agents).agents))
            return row ? referencedAppId(row) : null
        }),
    )
    return embeds.filter((_, index) => answering[index] === appId)
}

/** Create an embed open to any site and point it at the agent. A failed bind archives it again. */
export const createEmbed = async (
    client: EmbedClient,
    scope: Scope,
    appId: string,
    name: string,
): Promise<string> => {
    const res = await client
        .createChannelConnection(
            {
                connection: {
                    channel: "embed",
                    name: name.trim() || null,
                    data: {allowed_origins: ""},
                },
            },
            scope,
        )
        .catch(rethrow(t("publish.createEmbedError")))
    const id = asText(asRecord(asRecord(res).connection).id)
    if (!id) throw new Error(t("publish.createdWithoutId"))
    try {
        await pointConnectionAt({client, scope, appId, connectionId: id})
    } catch (error) {
        await client.archiveChannelConnection({connection_id: id}, scope).catch(() => null)
        throw new Error(clientErrorMessage(error, t("publish.connectEmbedError")))
    }
    return id
}

/** Save the name, the domains and the appearance. `data` merges key by key on the API. */
export const saveEmbed = async (
    client: EmbedClient,
    scope: Scope,
    settings: EmbedSettings,
): Promise<void> => {
    const {id, name, appearance} = settings
    await client
        .editChannelConnection(
            {
                connection_id: id,
                connection: {
                    id,
                    name: name.trim() || null,
                    data: {
                        allowed_origins: storedOrigins(settings),
                        appearance: {
                            avatar_url: appearance.avatarUrl.trim() || null,
                            greeting: appearance.greeting.trim() || null,
                            starters: appearance.starters
                                .map((starter) => starter.trim())
                                .filter(Boolean)
                                .slice(0, MAX_STARTERS),
                            theme: appearance.theme,
                            accent: appearance.accent.trim() || null,
                        },
                    },
                },
            },
            scope,
        )
        .catch(rethrow(t("publish.saveEmbedError")))
}

/** The iframe snippet from the connection's setup document. */
export const fetchEmbedSnippet = async (
    client: EmbedClient,
    scope: Scope,
    connectionId: string,
): Promise<string> => {
    const res = await client
        .fetchChannelConnectionSetup({connection_id: connectionId}, scope)
        .catch(rethrow(t("publish.loadSnippetError")))
    const content = asText(asRecord(asRecord(asRecord(res).setup).document).content)
    if (!content) throw new Error(t("publish.loadSnippetError"))
    return content
}

/** A ready prompt that asks an AI coding assistant to add the snippet to a website. */
export const embedAssistantPrompt = (snippet: string): string =>
    [
        "Add my Agenta agent's chat to my website.",
        "",
        "1. Put the iframe from the snippet below where the chat should appear, for example in a shared layout.",
        "2. Keep the snippet exactly as given. The embed ID in the iframe URL identifies the agent.",
        "3. Optional: pass a visitor key, a display name and page context with the `agenta:init` and `agenta:context` messages shown in the snippet's script. The visitor key must be a random secret of at least 128 bits that you store for each logged-in user. Never use a user ID or an email as the visitor key.",
        "4. After you deploy, load the page and confirm that the chat appears.",
        "5. If the chat does not load and domain checks are on, add the site's domain in Agenta under Channels > Embed.",
        "",
        "The snippet:",
        "",
        "```html",
        snippet.trimEnd(),
        "```",
        "",
    ].join("\n")

export const archiveEmbed = async (
    client: EmbedClient,
    scope: Scope,
    connectionId: string,
): Promise<void> => {
    await client
        .archiveChannelConnection({connection_id: connectionId}, scope)
        .catch(rethrow(t("publish.archiveEmbedError")))
}
