/** Sizes of rows and labels in the pane. The bar, header, body and footer are in `pane-metrics.ts`. */
export const PART = {
    /** The label over a group: 28px, the meta size. */
    label: "min-h-7 text-meta font-medium text-muted-foreground",
    row: {1: "min-h-row-single", 2: "min-h-row-double"},
    rowPad: "px-2 py-1 gap-2",
    group: "rounded-lg border border-solid border-border",
    /** Between a label and its group. */
    labelGap: "gap-1",
    /** 28px, 44px on a phone or in a narrow pane. */
    treeRow: "min-h-row-dense in-data-[part-size=phone]:min-h-11",
    /** 44px on a phone or in a narrow pane, for a kit control in a body. */
    touch: "in-data-[part-size=phone]:min-h-11",
} as const
