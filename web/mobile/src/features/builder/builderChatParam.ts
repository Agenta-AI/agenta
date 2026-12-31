/**
 * The query parameter that names the builder chat of an agent page opened in a new browser tab
 * ("Open <agent> in a new tab"). The new tab has no chat in memory, so the link names it, the way
 * the builder page link names its chat in the path.
 */
export const BUILDER_CHAT_PARAM = "builderChat"

/** `href` with the builder chat `chatId` named in its query. */
export const withBuilderChat = (href: string, chatId: string) =>
    `${href}${href.includes("?") ? "&" : "?"}${BUILDER_CHAT_PARAM}=${encodeURIComponent(chatId)}`

/** The builder chat the address of this page names, or null. */
export const readBuilderChatParam = (): string | null => {
    if (typeof window === "undefined") return null
    return new URLSearchParams(window.location.search).get(BUILDER_CHAT_PARAM) || null
}
