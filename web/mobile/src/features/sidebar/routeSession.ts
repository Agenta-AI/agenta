type Query = Record<string, string | string[] | undefined>

/** The session on screen: a session page's, or the one open on the builder page. */
export const openSessionId = ({session_id: session, chat}: Query): string | null => {
    if (typeof session === "string") return session
    return Array.isArray(chat) ? (chat[0] ?? null) : null
}
