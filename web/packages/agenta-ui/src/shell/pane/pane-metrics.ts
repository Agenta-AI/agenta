/** Sizes of the pane's frame. Rows and labels are in `composed/layout/part-metrics.ts`. */
export const PANE = {
    bar: "h-header px-2",
    tab: "h-control-sm px-2 text-label font-medium",
    header: "h-header px-3",
    /** The one column, 760px at every width. */
    column: "mx-auto w-full max-w-content-md",
    body: "p-3",
    /** Between groups. */
    stack: "gap-4",
    /** 52px with the line above it. */
    footer: "min-h-[calc(var(--spacing)*13-1px)] px-3 py-2",
    button: "size-control-sm",
} as const
