/**
 * The link from a builder chat to what it is about, kept in this browser (design D12, shared
 * contract SC8). Per user and project: for each subject key (`subjectKey`, an agent's bare id),
 * its builder chat ids, newest first. No server field holds the link, so another browser does
 * not know it (documented limit).
 *
 * Every read and write survives a browser that refuses storage: the panel then opens a new chat.
 */

/** At most this many chats are kept per subject; the oldest go first. */
const MAX_CHATS_PER_SUBJECT = 50

export const builderChatsKey = (userId: string, projectId: string) =>
    `agenta:builder:chats:${userId}:${projectId}`

type ChatLinks = Record<string, string[]>

const readLinks = (key: string): ChatLinks => {
    try {
        const parsed: unknown = JSON.parse(window.localStorage.getItem(key) ?? "{}")
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {}
        const links: ChatLinks = {}
        for (const [subject, ids] of Object.entries(parsed)) {
            if (!Array.isArray(ids)) continue
            links[subject] = ids.filter((id): id is string => typeof id === "string" && !!id)
        }
        return links
    } catch {
        return {}
    }
}

/** The chat subject whose list holds `sessionId`, or null. */
const ownerOf = (links: ChatLinks, sessionId: string): string | null =>
    Object.keys(links).find((subject) => links[subject]?.includes(sessionId)) ?? null

/** The builder chat ids about the subject key `subject`, newest first. Empty when storage cannot be read. */
export const readBuilderChats = (userId: string, projectId: string, subject: string): string[] =>
    readLinks(builderChatsKey(userId, projectId))[subject] ?? []

/**
 * The agent this browser linked `sessionId` to, or null when no agent lists it or storage cannot
 * be read.
 */
export const linkedAgentIdOf = (
    userId: string,
    projectId: string,
    sessionId: string,
): string | null => {
    const owner = ownerOf(readLinks(builderChatsKey(userId, projectId)), sessionId)
    // Other subjects are keyed `<kind>:<id>` or by list name; only an agent keeps its bare id.
    return owner && !owner.includes(":") && !LIST_SUBJECT_KEYS.includes(owner) ? owner : null
}

const LIST_SUBJECT_KEYS: readonly string[] = [
    "skills",
    "automations",
    "agents",
    "sessions",
    "connections",
]

/**
 * Puts `sessionId` first in the list of the subject key `subject`. A chat stays with its first
 * subject: a chat already listed under another subject is left there. True when the chat is new
 * to the list and stored.
 */
export const rememberBuilderChat = (
    userId: string,
    projectId: string,
    subject: string,
    sessionId: string,
): boolean => {
    const key = builderChatsKey(userId, projectId)
    const links = readLinks(key)
    const owner = ownerOf(links, sessionId)
    if (owner && owner !== subject) return false
    const chats = [sessionId, ...(links[subject] ?? []).filter((id) => id !== sessionId)]
    links[subject] = chats.slice(0, MAX_CHATS_PER_SUBJECT)
    try {
        window.localStorage.setItem(key, JSON.stringify(links))
    } catch {
        // Storage refused: the chat works, the panel just cannot find it again.
        return false
    }
    return !owner
}
