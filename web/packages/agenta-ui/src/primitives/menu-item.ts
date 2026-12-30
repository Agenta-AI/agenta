/**
 * The one row every menu-like list renders: DropdownMenu, ContextMenu, Select, Combobox and
 * Command items. 32px tall, 8px side padding, a 16px icon 8px from the text (ROW-02, SPACE-03).
 * 44px where `--menu-row` says so: a phone's sheet, and the phone size of a pane.
 */
export const MENU_ITEM = [
    "relative box-border flex min-h-[var(--menu-row,2rem)] w-full cursor-pointer select-none items-center gap-2 outline-none",
    // ROW-04: 2px between two menu rows, so each hover fill stands on its own.
    "ag-menu-row [.ag-menu-row+&]:mt-0.5",
    "rounded-sm px-2 py-1 text-label",
    // `accent`, not `muted` (in dark `--muted` is the panel). In a glide list the glide is the fill.
    "not-in-[.ag-glide-list]:data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground",
    // cmdk writes data-disabled="false" on every enabled row, so presence alone is not enough.
    "[&[data-disabled]:not([data-disabled=false])]:pointer-events-none [&[data-disabled]:not([data-disabled=false])]:opacity-50",
    "[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
].join(" ")

/** Left padding for an item with an indicator or an inset label: 8 + 16 icon + 8 gap. */
export const MENU_ITEM_INSET = "pl-8"

/** The panel every menu draws in: the composer's 1px border and a light shadow. */
export const MENU_SURFACE =
    "box-border rounded-lg border border-solid border-border bg-popover text-popover-foreground shadow-menu font-portal"
