import type {ComponentType, MouseEvent, ReactNode} from "react"

import type {SessionTreeRow} from "@agenta/sessions/tree"

import type {SessionMark} from "./sessionRow"

/** What the drag engine reads off a row: `hidden` is a page that waits in "More". */
export interface SidebarDragItem {
    zone: string
    id: string
    kind: "row" | "group" | "hidden"
}

/** One page of the sidebar, or a group of pages (`children`). */
export interface SidebarPage {
    key: string
    title: string
    icon?: ReactNode
    link?: string
    /** Next's `<Link prefetch>`; unset keeps Next's default. */
    prefetch?: boolean
    /** Extra work of a plain click, beside following the link. */
    onClick?: (event: MouseEvent) => void
    /** Route prefixes that select the row; empty opts it out. Defaults to `[link]`. */
    matchLinks?: readonly string[]
    children?: SidebarPage[]
    /** It starts something: drawn as a button, and never the open row. */
    button?: boolean
    /** Quiet text at the end of the row (the version). */
    suffix?: ReactNode
    /** A control at the end of the row that shows on hover, focus and touch. A phone has none. */
    action?: ReactNode
    /** Controls at the end of the row that always show. */
    trailing?: ReactNode
    /** Icon rail: a menu that opens on hover, in place of the tooltip. */
    flyout?: {className: string; content: ReactNode}
    /** Red: it ends something. */
    danger?: boolean
    /** Its data still loads: the row holds a placeholder bar in place of the name. */
    pending?: boolean
}

/** One entry of a menu. Entries of a group stay together; a line separates two groups. */
export interface SidebarMenuItem {
    key: string
    label: string
    icon?: ReactNode
    danger?: boolean
    disabled?: boolean
    onSelect: () => void
}
export type SidebarMenuGroups = SidebarMenuItem[][]

/** One session in the list. */
export interface SidebarSessionItem {
    key: string
    title: string
    link: string
    mark: SessionMark | null
    menu: () => SidebarMenuGroups
    /** Saves a new name. Absent: the person may not rename it. */
    onRename?: (name: string) => Promise<boolean>
    tree?: {
        row: Pick<
            SessionTreeRow<unknown>,
            | "depth"
            | "columns"
            | "childCount"
            | "descendantCount"
            | "collapsed"
            | "talkHidden"
            | "drop"
        >
        onToggle: () => void
    }
    drag?: SidebarDragItem
}

/** What stands in place of rows that did not load. */
export interface SidebarFailure {
    text: string
    onRetry: () => void
    retrying: boolean
}

export interface SidebarListGroup {
    key: string
    title: string
    /** 16px and plain: the heading then stands in line with the pages. */
    icon?: ReactNode
    /** What is inside, for a closed heading. */
    mark: SessionMark | null
    open: boolean
    onToggle: () => void
    /** "+" of an agent: a link, so a middle click opens it in another tab. */
    add?: {link: string; label: string; onClick?: (event: MouseEvent) => void}
    /** Opens the agent's own sidebar. */
    enter?: {label: string; onClick: () => void}
    drag?: SidebarDragItem
    /** Every row, also while the group is closed: the open session stays in view. */
    rows: SidebarSessionItem[]
    failure?: SidebarFailure
}

/** What follows the last group. */
export type SidebarListTail =
    | {kind: "none"}
    | {kind: "loading"}
    | {kind: "more"; text: string; onSelect: () => void}
    | ({kind: "failed"} & SidebarFailure)

/** The one state a session list is in. "empty" draws nothing. */
export type SidebarListState =
    /** `icons`: the headings on their way have an icon. */
    | {kind: "loading"; icons: boolean}
    | {kind: "empty"}
    | {kind: "no-match"; text: string}
    | ({kind: "failed"} & SidebarFailure)
    | {kind: "ready"; groups: SidebarListGroup[]; tail: SidebarListTail}

/** The pages the person arranges: reorder, hide in "More", show again. */
export interface SidebarArrange {
    /** The pages in "More", in order. */
    hidden: SidebarPage[]
    /** Nothing differs from the default: "Reset to default" is off. */
    pristine: boolean
    /** Rows move by drag and by Alt with the arrow keys. */
    movable: boolean
    onArrange: (visible: string[], hidden: string[]) => void
    onReset: () => void
    onEdit: () => void
}

/** Pages with icons. They stay on the icon rail. */
export interface SidebarPagesSection {
    kind: "pages"
    key: string
    items: SidebarPage[]
    /** A quiet caption over the rows (Settings' groups). */
    title?: string
    arrange?: SidebarArrange
    /** Where height is short (a phone, a low window): the rows before "More". Absent: every row. */
    shortLimit?: number
}

/** The session list under the pages. It is not on the icon rail. */
export interface SidebarListSection {
    kind: "list"
    key: string
    state: SidebarListState
    /** The list's own control on the first heading's line: the filter, or search. It shows on
     * hover and focus, and always while `active` (a filter is on). */
    action?: {button: ReactNode; active: boolean}
    /** On a phone the header has search, then the list's own control. */
    search?: ReactNode
    /** Scrolled near the end: load the next page. */
    onReachEnd?: () => void
}

export type SidebarSection = SidebarPagesSection | SidebarListSection

export type SidebarSelection =
    | {mode: "route"; pinnedKey?: string}
    | {mode: "controlled"; selectedKey: string; onSelect: (key: string) => void}

/** Where the sidebar shows: beside the page, over it on a tablet, or over most of it on a phone. */
export type SidebarSurface = "docked" | "tablet" | "phone"

export interface SidebarView {
    /** The icon rail. Parts it hides must not load. */
    collapsed: boolean
    surface: SidebarSurface
    /** Height is short: the pages and the list scroll as one. */
    short: boolean
    /** Set only where the sidebar is an overlay: its header shows a close button. */
    onDismiss?: () => void
}

export type SidebarSlot = ComponentType<SidebarView>

/** One sidebar: what it lists, what is open, and its fixed rows. */
export interface SidebarScope {
    id: string
    useSelection: (view: SidebarView) => SidebarSelection
    useSections: (view: SidebarView) => SidebarSection[]
    header: SidebarSlot
    footer: SidebarSlot
}
