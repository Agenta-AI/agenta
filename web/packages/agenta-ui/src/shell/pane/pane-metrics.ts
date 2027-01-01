/** Sizes of the pane's frame. Rows and labels are in `composed/layout/part-metrics.ts`. */
export const PANE = {
    /** 48px. The tabs start at 16px; the glyph of the last icon ends at 16px. */
    bar: "h-12 pl-4 pr-3",
    /** 30px, 14/20 regular; the open tab is medium. */
    tab: "h-7.5 pl-2 text-body font-normal leading-5",
    /** A tab's label is medium when open. A hidden copy (`data-label`) holds that width at rest. */
    tabLabel:
        "min-w-0 truncate after:invisible after:block after:h-0 after:overflow-hidden after:font-medium after:content-[attr(data-label)/'']",
    header: "h-header px-4",
    /** The one column at every width: 760px of content, and the 16px inset of its parts. */
    column: "mx-auto w-full max-w-[calc(var(--content-md)+2rem)]",
    body: "px-4 pt-3 pb-4",
    /** Between groups. */
    stack: "gap-4",
    /** 52px with the line above it. */
    footer: "min-h-[calc(var(--spacing)*13-1px)] px-3 py-2",
    /** 69px with the line above it: a 44px button, 16px from the screen's edges. */
    footerPhone: "px-4 pt-2 pb-4",
    line: "border-0 border-t border-solid border-border-muted",
    /** An icon of the bar or of a header: 24px, 2px apart. */
    icon: "size-control-xs rounded-md",
    icons: "flex shrink-0 items-center gap-0.5",
} as const
