import type {ListRowEnd, RowBadge} from "@agenta/ui/composed"

/** "new" and "edited" are changes not saved yet; "invalid" and "incomplete" block a run. */
export type ItemRowStatusTone = "new" | "edited" | "invalid" | "incomplete"

/** What a configuration item's row says about the item. */
export interface ItemRowStatus {
    tone: ItemRowStatusTone
    /** Absent: the row states the problem in its own words, and no badge shows. */
    label?: string
    tooltip?: string
    /** Why the item needs setup. */
    reason?: string
    /** Set by the server's needs-setup check (opening the row fixes it). */
    needsSetup?: boolean
    /** The words of the button that fixes it; it takes the badge's place. */
    action?: string
}

const TONE = {
    new: "success",
    edited: "info",
    invalid: "destructive",
    incomplete: "warning",
} as const

/** An item's status as the badge of its `ListRow`; none when there is nothing to say. */
export const statusBadge = (status: ItemRowStatus | undefined): RowBadge | undefined =>
    status?.label
        ? {
              kind: "status",
              tone: TONE[status.tone],
              label: status.label,
              tooltip: status.tooltip ?? status.reason,
          }
        : undefined

/** The end of a row that shows only its status. */
export const statusEnd = (status: ItemRowStatus | undefined): ListRowEnd | undefined => {
    const badge = statusBadge(status)
    return badge ? {kind: "badge", badge} : undefined
}
