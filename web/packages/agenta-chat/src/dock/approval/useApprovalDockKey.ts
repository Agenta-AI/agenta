import {useRef} from "react"

import type {PendingApproval} from "../../model/approvals"

/**
 * The approval dock's entry key. It stays the same while the batch keeps any of its gates, so
 * answering one row does not remount the dock; a new batch gets a new key and opens fresh.
 */
export const useApprovalDockKey = (approvals: readonly PendingApproval[]): string => {
    const batch = useRef<{key: string; ids: Set<string>} | null>(null)
    const ids = approvals.map((approval) => approval.approvalId)
    const current = batch.current
    if (current && ids.some((id) => current.ids.has(id))) {
        for (const id of ids) current.ids.add(id)
    } else if (ids.length > 0) {
        batch.current = {key: `approval:${ids[0]}`, ids: new Set(ids)}
    }
    return batch.current?.key ?? "approval"
}
