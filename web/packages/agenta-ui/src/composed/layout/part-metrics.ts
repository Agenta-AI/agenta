/** Sizes of rows and labels in the pane. The bar, header, body and footer are in `pane-metrics.ts`. */
export const PART = {
    /** The label over a group: 24px, 13/18 medium. */
    label: "min-h-6 text-label font-medium text-muted-foreground",
    /** 40px and 52px; 44px and 56px on a phone or in a narrow pane. */
    row: {
        1: "min-h-10 in-data-[part-size=phone]:min-h-11",
        2: "min-h-13 in-data-[part-size=phone]:min-h-14",
    },
    rowPad: "px-2 py-1 gap-2",
    /** A row with a block of text under its title. */
    rowPadPreview: "px-2 pt-2 pb-3 gap-2",
    /** The title of a row: 14/20 regular. */
    rowTitle: "text-body font-normal leading-5",
    /** The second line of a row, and the line of an empty section: 12/16 regular. */
    rowMeta: "text-meta font-normal",
    /** The value at the end of a row: 13/18 regular. */
    rowValue: "text-label font-normal",
    /** The block of text under a title: 13/20 regular. */
    rowPreview: "mt-0.5 text-label font-normal leading-5",
    /** The place of a loading Mark. */
    mark: "size-6 rounded-sm",
    /** A half-pixel line around a group. It is a ring, so it takes no room from the rows. */
    group: "overflow-hidden rounded-md shadow-[0_0_0_0.5px_var(--border)]",
    /** The half-pixel line between two rows (`data-group-row`), also when each is in a fold. */
    rowLines: [
        "[&>[data-group-row]+[data-group-row]]:border-t-[0.5px] [&>[data-group-row]+[data-group-row]]:border-solid [&>[data-group-row]+[data-group-row]]:border-border",
        "[&>[data-fold]+[data-fold]>[data-group-row]]:border-t-[0.5px] [&>[data-fold]+[data-fold]>[data-group-row]]:border-solid [&>[data-fold]+[data-fold]>[data-group-row]]:border-border",
    ].join(" "),
    /** Between a label and its group. */
    labelGap: "gap-1.5",
    /** 28px, 44px on a phone or in a narrow pane. */
    treeRow: "min-h-row-dense in-data-[part-size=phone]:min-h-11",
    /** 44px on a phone or in a narrow pane, for a kit control in a body. */
    touch: "in-data-[part-size=phone]:min-h-11",
} as const
