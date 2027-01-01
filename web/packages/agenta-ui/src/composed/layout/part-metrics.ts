const THIN_RING = "shadow-[0_0_0_var(--border-w-thin)_var(--border)]"

/** Sizes of rows and labels in the pane. The bar, header, body and footer are in `pane-metrics.ts`. */
export const PART = {
    /** The label over a group: 24px, 13/18 medium; 32px on a phone. */
    label: "min-h-6 in-data-[part-size=phone]:min-h-8 text-label font-medium text-muted-foreground",
    /** 40px and 52px; one line is 44px on a phone or in a narrow pane. */
    row: {
        1: "min-h-10 part-small:min-h-11",
        // 6.5px, so that 20px and 18px of text stay in the 52px, and a third line has room.
        2: "min-h-13 in-data-[part-size=phone]:py-[6.5px]",
    },
    rowPad: "px-2 py-1 gap-2 in-data-[part-size=phone]:px-3",
    /** A row with a block of text under its title. */
    rowPadPreview: "px-2 pt-2 pb-3 gap-2 in-data-[part-size=phone]:px-3",
    /** The title of a row: 14/20 regular. */
    rowTitle: "text-body font-normal leading-5",
    /** The second line of a row, and the line of an empty section: 12/16 regular. */
    rowMeta: "text-meta font-normal",
    /** The value at the end of a row: 13/18 regular. */
    rowValue: "text-label font-normal",
    /** The block of text under a title: 13/20 regular. */
    rowPreview: "mt-0.5 text-body-sm",
    /** The place of a loading Mark. */
    mark: "size-6 rounded-sm in-data-[part-size=phone]:size-4.5",
    /** The thin line around a group. It is a ring, so it takes no room from the rows. */
    group: `overflow-hidden rounded-md ${THIN_RING}`,
    /** The same line for a frame that is not a group. */
    ring: THIN_RING,
    /** The thin line between two rows (`data-group-row`), also when each is in a fold. */
    rowLines: [
        "[&>[data-group-row]+[data-group-row]]:border-t-[length:var(--border-w-thin)] [&>[data-group-row]+[data-group-row]]:border-solid [&>[data-group-row]+[data-group-row]]:border-border",
        "[&>[data-fold]+[data-fold]>[data-group-row]]:border-t-[length:var(--border-w-thin)] [&>[data-fold]+[data-fold]>[data-group-row]]:border-solid [&>[data-fold]+[data-fold]>[data-group-row]]:border-border",
    ].join(" "),
    /** Between a label and its group: 6px, 8px on a phone. */
    labelGap: "gap-1.5 in-data-[part-size=phone]:gap-2",
    /** 30px, 44px on a phone or in a narrow pane. */
    treeRow: "min-h-7.5 part-small:min-h-11",
} as const
