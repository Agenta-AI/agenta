import {composerDraftBySession} from "@agenta/chat/state"

/** The draft that is typed while the chat, and so its session, is not known. */
const NO_CHAT = "builder:loading"

export const typedDraft = (sessionId = NO_CHAT) => composerDraftBySession.get(sessionId)

export const keepTypedDraft = (text: string, sessionId = NO_CHAT) => {
    if (text.trim()) composerDraftBySession.set(sessionId, text)
    else composerDraftBySession.delete(sessionId)
}

/** The chat is known now: what was typed before goes after the draft it has. */
export const giveTypedDraft = (sessionId: string) => {
    const typed = composerDraftBySession.get(NO_CHAT)
    if (!typed) return
    composerDraftBySession.delete(NO_CHAT)
    const own = composerDraftBySession.get(sessionId)
    composerDraftBySession.set(sessionId, own ? `${own}\n\n${typed}` : typed)
}
