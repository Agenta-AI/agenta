import type {PendingApproval} from "@agenta/chat/model"
import type {SessionRecord} from "@agenta/entities/session"
import type {UIMessage} from "ai"

import type {EmbedChoice, EmbedConversation} from "./embedClient"

/** What the list must show before a first message, `!new` or `!use` counts as done. */
export type EmbedAwaiting =
    | {kind: "thread"; previousThreadId: string | null}
    | {kind: "session"; target: EmbedConversation}

/** The server's current conversation: the newest row, which is where the next message goes. */
export const currentConversation = (
    conversations: EmbedConversation[] | undefined,
): EmbedConversation | null => conversations?.[0] ?? null

export const isAwaitingSatisfied = (
    awaiting: EmbedAwaiting,
    conversations: EmbedConversation[] | undefined,
): boolean => {
    const current = currentConversation(conversations)
    if (!current) return false
    return awaiting.kind === "thread"
        ? current.thread_id !== awaiting.previousThreadId
        : current.session_id === awaiting.target.session_id
}

export const latestRecordSequence = (records: SessionRecord[]): number =>
    records.reduce((max, record) => Math.max(max, record.sequence ?? 0), 0)

/** The live-preview entities the records now hold, so their preview can retire. */
export const recordedEntityIds = (records: SessionRecord[]): Set<string> =>
    new Set(
        records.flatMap((record) => {
            const payload = record.payload as Record<string, unknown> | null
            if (!payload) return []
            const id =
                payload.type === "message" || payload.type === "thought"
                    ? payload.message_id
                    : payload.type === "tool_result"
                      ? payload.id
                      : undefined
            return typeof id === "string" ? [id] : []
        }),
    )

export const userMessageCount = (messages: UIMessage[]): number =>
    messages.filter((message) => message.role === "user").length

/** Shown when a sent message gets no reply. Fixed text: the failure's own text is internal. */
export const REPLY_FAILED_TEXT = "The agent could not reply. Try again."

/** Messages this widget sent that wait for a reply, and the counts from before the first. */
export interface PendingSends {
    /** Null for a first message, whose conversation does not exist yet. */
    sessionId: string | null
    userCount: number
    unstartedTurns: number
    messages: {text: string; fileNames: string[]}[]
}

/** The sent messages the records do not hold yet. */
export const unrecordedSends = (pending: PendingSends, recordMessages: UIMessage[]) =>
    pending.messages.slice(Math.max(0, userMessageCount(recordMessages) - pending.userCount))

/** The sends wait until the records hold them all and a reply follows, or a turn never started. */
export const sendOutcome = (
    pending: PendingSends,
    recordMessages: UIMessage[],
    unstartedTurns: number,
): "waiting" | "replied" | "failed" => {
    // A turn that never started writes nothing to the session: only the count shows it.
    const failed = unstartedTurns - pending.unstartedTurns
    const recorded = userMessageCount(recordMessages) - pending.userCount
    if (failed > 0 && recorded + failed >= pending.messages.length) return "failed"
    if (recorded < pending.messages.length) return "waiting"
    // A turn that ended writes its answer or its error after the message.
    if (recordMessages[recordMessages.length - 1]?.role === "user") return "waiting"
    return failed > 0 ? "failed" : "replied"
}

/** The step to show: the one the open choice names, else the last, which the server asks about. */
export const openApproval = (
    pending: PendingApproval[],
    choice: EmbedChoice | null,
): PendingApproval | null =>
    pending.find((approval) => approval.approvalId === choice?.approvalId) ??
    pending[pending.length - 1] ??
    null

/** The token that answers this step, or null while the open choice is about another one. */
export const choiceToken = (
    choice: EmbedChoice | null,
    approvalId: string,
    pending: PendingApproval[],
    approved: boolean,
): string | null => {
    if (!choice) return null
    // An older choice names no step: with one step waiting it can only be that one.
    if (choice.approvalId === null ? pending.length !== 1 : choice.approvalId !== approvalId)
        return null
    // The outbox writes `<interaction row id>:<option>`.
    return choice.tokens.find((token) => token.endsWith(approved ? ":approve" : ":deny")) ?? null
}

/** A message this widget sent, shown until the session's records hold it. */
export const optimisticUserMessage = (
    {text, fileNames}: {text: string; fileNames: string[]},
    index: number,
): UIMessage =>
    ({
        id: `embed-pending-send-${index}`,
        role: "user",
        parts: [
            ...(text ? [{type: "text", text}] : []),
            ...fileNames.map((name) => ({
                type: "file",
                mediaType: "application/octet-stream",
                filename: name,
                url: "",
            })),
        ],
    }) as UIMessage
