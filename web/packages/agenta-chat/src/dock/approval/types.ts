import type {PendingApproval} from "../../model/approvals"
import type {DockAccess} from "../types"

/** Another session's approval: whose session asks, and how to open it. */
export interface ApprovalDockAsker {
    sessionName: string
    ownerName: string
    openSession: () => void
}

export interface ApprovalDockProps {
    /** One approval group: this chat's current turn, or one other session's pending gates. */
    approvals: PendingApproval[]
    /** Answer one gate; rejects when the answer did not land. `reason` tells the agent why. */
    respond: (id: string, approved: boolean, reason?: string) => Promise<void>
    /** Answer several gates at once; rejects when the answer did not land. */
    respondAll: (ids: string[], approved: boolean) => Promise<void>
    /** The agent revision whose configuration "Always allow" writes (in a builder chat, the builder's). */
    entityId?: string
    access: DockAccess
    /** The composer holds a draft: Approve turns to outline, so Send is the one filled button. */
    composerHasDraft: boolean
    /** Set for another session's approvals. */
    asker?: ApprovalDockAsker
}
