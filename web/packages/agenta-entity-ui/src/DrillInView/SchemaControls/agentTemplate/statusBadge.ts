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

const TONE_ORDER: Record<ItemRowStatusTone, number> = {invalid: 0, incomplete: 1, edited: 2, new: 3}

/** The worst of several statuses, and how many share its tone. */
export const worstStatus = (
    statuses: readonly (ItemRowStatus | undefined)[],
): {status: ItemRowStatus; count: number} | null => {
    let worst: {status: ItemRowStatus; count: number} | null = null
    for (const status of statuses) {
        if (!status) continue
        const order: number = worst ? TONE_ORDER[status.tone] - TONE_ORDER[worst.status.tone] : -1
        if (order < 0) worst = {status, count: 1}
        else if (worst && order === 0) worst = {status: worst.status, count: worst.count + 1}
    }
    return worst
}

const TONE = {
    new: "default",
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
