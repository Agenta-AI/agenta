import {refusedSendMessage, SendRefusedError} from "@agenta/chat/model"
import type {SessionSharingState} from "@agenta/entities/sharing"

import {sharingCopy} from "@/lib/sharingCopy"

/** Why the composer gives way to a notice. Null = the reader can send. */
type SessionReadOnlyReason =
    | "private_agent"
    | "role_view_only"
    | "no_owner"
    | "owner_left"
    | "viewer"
    | "access_unknown"

/**
 * The one rule for a read-only chat. A hidden agent wins (nothing can run it); then the session
 * state the server computed: no `can_send` on an ownerless chat, on a chat whose owner left, and
 * for a Viewer. Unknown sharing (still loading, or the read failed) gives no reason here: see
 * `sessionAccessKnown`, which keeps the controls off until the state is known.
 */
export const sessionReadOnlyReason = ({
    sharing,
    agentHidden,
}: {
    sharing: SessionSharingState | null | undefined
    agentHidden: boolean
}): SessionReadOnlyReason | null => {
    if (agentHidden) return "private_agent"
    if (!sharing || sharing.can_send) return null
    // A channel chat is the project's: only the reader's own role keeps them from sending.
    if (sharing.not_shareable_reason === "channel") return "role_view_only"
    if (!sharing.policy.owner_user_id) return "no_owner"
    if (!sharing.owner_is_active) return "owner_left"
    // The owner who cannot send has lost the agent, not the chat.
    if (sharing.my_role === "owner") return "private_agent"
    return "viewer"
}

/**
 * Whether the chat knows what this reader may do. A session that exists on the server needs a
 * sharing state that loaded and did not fail since: until then nothing on screen may send,
 * approve or answer (the server would refuse a Viewer, but the controls must not pretend). A
 * session minted in this browser (`fresh`) has no sharing row yet and belongs to its creator,
 * so it keeps sending as before. The chat screen also passes an empty chat this tab created as
 * `fresh`: it has no row either, and a reload has cleared the marker.
 */
export const sessionAccessKnown = ({
    fresh,
    loaded,
    failed,
}: {
    fresh: boolean
    /** The sharing state is in hand. */
    loaded: boolean
    /** The last read of it failed (a 404 included). */
    failed: boolean
}): boolean => fresh || (loaded && !failed)

/** The notice for a reason: why (muted), then what to do (foreground), when someone can act. */
export const sessionReadOnlyText = (
    reason: SessionReadOnlyReason,
    owner: string,
): {text: string; ask: string | null} => {
    switch (reason) {
        case "private_agent":
            return {
                text: sharingCopy.composerPrivateAgent,
                ask: sharingCopy.composerPrivateAgentAsk,
            }
        case "role_view_only":
            return {text: sharingCopy.composerRoleViewOnly, ask: sharingCopy.composerRoleAsk}
        case "no_owner":
            return {text: sharingCopy.composerNoOwner, ask: null}
        case "owner_left":
            return {text: sharingCopy.composerOwnerLeft(owner), ask: null}
        case "viewer":
            return {text: sharingCopy.composerRoleViewOnly, ask: sharingCopy.composerViewer(owner)}
        case "access_unknown":
            return {text: sharingCopy.composerAccessUnknown, ask: null}
    }
}

/** What a read-only chat hands its composer slot and its approval dock. */
export interface SessionReadOnly {
    reason: SessionReadOnlyReason
    /** Why the reader cannot send. */
    text: string
    /** What the reader can do about it, in the foreground; null when no one can be asked. */
    ask: string | null
    /** The whole notice as one sentence pair. */
    notice: string
    /** Under a read-only approval card; null when no one is known to be able to answer. */
    approvalNote: string | null
}

/**
 * A send the server refused at admission: the sender may still read this chat but may no longer
 * run its agent (the agent went private, or its owner changed). The composer is only on screen
 * for someone the chat let send, so an access refusal here is about the agent.
 */
export const isAgentAccessRefusal = (error: unknown): boolean =>
    error instanceof SendRefusedError &&
    (error.refusalCode === "access_denied" || error.status === 403 || error.status === 404)

/** The composer banner's sentence for a refused send; the sharing case has its own. */
export const sendRefusalMessage = (error: unknown): string =>
    isAgentAccessRefusal(error)
        ? `${sharingCopy.refusedSubject} ${sharingCopy.refusedNoAgentAccess}`
        : refusedSendMessage(error)
