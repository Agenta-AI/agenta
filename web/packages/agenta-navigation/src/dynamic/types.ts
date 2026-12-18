import type {MouseEvent, ReactElement, ReactNode} from "react"

import type {ListQueryState} from "@agenta/entities/shared"
import type {Atom, WritableAtom} from "jotai"

/** Entity kind for icon/tone selection. Mirrors oss ReferenceTone — keep the literals in sync. */
export type SidebarEntityKind =
    | "app"
    | "variant"
    | "testset"
    | "query"
    | "evaluator"
    | "environment"

/**
 * Minimal shape every dynamic entity row needs. Entity types from
 * `@agenta/entities` (Workflow, Testset, …) are structurally assignable to this.
 */
export interface SidebarEntityRef {
    id: string
    name?: string | null
    slug?: string | null
    /** Drawn under another row of its heading: it never drags, and the heading's cap skips it. */
    nested?: boolean
}

/**
 * Gated source state for one entity group.
 * - `idle`    group is closed → not fetched (the gate keeps the query unsubscribed)
 * - `loading` group is open and the backing query is pending
 * - `error`   the backing query failed
 * - `ready`   data is available (may still be empty)
 */
export interface SidebarEntitySource<TRef extends SidebarEntityRef = SidebarEntityRef> {
    status: "idle" | "loading" | "error" | "ready"
    refs: TRef[]
    error?: unknown
    /** Headings the rows sit under, in render order. Absent for an ungrouped entity. */
    groups?: SidebarEntityGroup[]
    /** Keys of groups whose rows are folded away. */
    collapsedKeys?: string[]
    /** Overrides the entity's static `emptyLabel` — e.g. "nothing matches these filters". */
    emptyLabel?: string
    /** Which of this source's rows and headings the user may hand-arrange. Absent = none. */
    reorder?: SidebarEntityReorder
}

/**
 * The manual-order zones a grouped source offers, resolved WITH the groups because it depends on
 * the active grouping. Items sharing a zone reorder against each other and nothing else.
 */
export interface SidebarEntityReorder {
    /** Zone the HEADINGS arrange in; absent leaves them fixed. */
    groupZone?: string
    /** The id a heading is SAVED under, or `undefined` to leave that heading fixed. Defaults to
     * the group key; headings that are not agents opt out entirely. */
    groupId?: (groupKey: string) => string | undefined
    /** Zone a heading's rows arrange in; `undefined` leaves that heading's rows fixed. */
    rowZone?: (groupKey: string) => string | undefined
}

/** One heading in a grouped entity list. */
export interface SidebarEntityGroup {
    key: string
    label: string
    /** Set when the heading IS an agent (agent grouping) — what its "+" starts a session with. */
    agentId?: string
}

/** A heading's open button: what it reads as, its glyph, and what it does. */
export interface SidebarGroupEnter {
    /** Accessible name and tooltip, e.g. "Open Demo shoot". */
    label: string
    /** The app's glyph: the mirror of the Back control that leaves the sidebar it opens. */
    icon: ReactNode
    onClick: () => void
}

/** A heading's "+": where it goes, what it reads as, and any extra click work. */
export interface SidebarGroupAdd {
    /** Followed on a plain click unless `onClick` prevents it; a modified click opens it as is. */
    link: string
    /** Accessible name, e.g. "New session with Demo shoot". */
    label: string
    /** Extra click work, outside React — it may `preventDefault` and navigate on its own. */
    onClick?: (event: MouseEvent) => void
}

/**
 * Author-facing config — this is all you write to add an entity to the registry.
 * Paths are project-relative; the resolver prefixes them with the active `projectURL`.
 */
export interface SidebarEntityConfig<TRef extends SidebarEntityRef = SidebarEntityRef> {
    /** Reference tone → icon (matches the entity chips in the TraceDrawer). */
    kind: SidebarEntityKind
    /** Optional icon override for entity kinds without a reference tone. */
    icon?: ReactNode
    /** Existing `@agenta/entities` list atom. Use `fromParts` if only query+data atoms exist. */
    listAtom: Atom<ListQueryState<TRef>>
    /** Row label, e.g. `(ref) => ref.name ?? ref.slug`. */
    getLabel: (ref: TRef) => string
    /** Project-relative detail path, e.g. `(ref) => `/testsets/${ref.id}``. */
    childPath: (ref: TRef) => string
    /** Prefixes the row is highlighted on; empty opts it out. Defaults to `[childPath]`. */
    childMatchPaths?: (ref: TRef) => string[]
    /** Shown (muted, disabled) when the group is open but has no items. */
    emptyLabel?: string
    /** Render NOTHING once the source is READY with no rows AND names no empty label of its own
     * (a filter that matched nothing names one). Only safe for a group with no collapse control.
     * Idle, loading and error still show a row. */
    hideWhenEmpty?: boolean
    /** Cap on rendered rows; overflow adds a "Show all" row. Defaults to 5. */
    maxItems?: number
    /** Zone this entity's rows arrange in, for an UNGROUPED list. Absent leaves them fixed. */
    dragZone?: string
    /** Project-relative path for the "Show all" overflow row. */
    showAllPath?: string
    /** Per-row icon, overriding the shared kind icon — for rows whose state differs from each
     * other (a session's liveness dot, say), where one icon for the whole group says nothing. */
    getIcon?: (ref: TRef) => ReactElement | null
    /** Optional row tooltip for context not shown by the label. */
    getTooltip?: (ref: TRef) => string | undefined
    /** Per-row classes, for state the label cannot carry (an archived session fades). */
    getRowClassName?: (ref: TRef) => string | undefined
    /** Extra work on click, alongside following `childPath` — e.g. handing the target to the
     * surface being navigated to. Runs in the default jotai store, not a hook. */
    getOnClick?: (ref: TRef) => () => void
    /** Wraps the rendered row so an entity can add per-row chrome (a kebab menu, a right-click
     * menu). Returns an ELEMENT, so the wrapper component — not this closure — owns the hooks. */
    wrapRow?: (ref: TRef, node: ReactNode) => ReactElement
    /** Which heading a row belongs under. Omit and the entity renders an ungrouped flat list. */
    getGroupKey?: (ref: TRef) => string
    /** Heading order and collapse state. Required alongside `getGroupKey`. */
    groupsAtom?: Atom<{
        groups: SidebarEntityGroup[]
        collapsedKeys: string[]
        emptyLabel?: string
        reorder?: SidebarEntityReorder
    }>
    /** Toggles a heading's collapse state. */
    toggleGroupAtom?: WritableAtom<string[], [string], void>
    /** The text a heading shows, when it is not the group's own label — e.g. a fixed heading
     * such as Pinned, which the app translates. Omit to show `group.label`. */
    groupLabel?: (group: SidebarEntityGroup) => string
    /** A heading's "+", or nothing for a heading that gets none. Given the project URL, since
     * the add's own click may need to build a route. */
    groupAdd?: (group: SidebarEntityGroup, projectURL: string) => SidebarGroupAdd | undefined
    /** A heading's open button, beside the "+", or nothing for a heading that gets none. Given
     * the project URL, since the click may need to build a route. */
    groupEnter?: (group: SidebarEntityGroup, projectURL: string) => SidebarGroupEnter | undefined
    /** How many rows a heading shows at most, or undefined for no cap of its own. The entity's
     * `maxItems` still bounds the whole list. */
    groupMaxItems?: (group: SidebarEntityGroup) => number | undefined
    /** `ref.id -> last used, in ms`. Ranked rows lead newest-first; the rest keep source order. */
    ranksAtom?: Atom<ReadonlyMap<string, number>>
}

/**
 * Resolved adapter produced by `defineSidebarEntity`. Ref type is erased to
 * `SidebarEntityRef` so the registry can hold heterogeneous entities in one record
 * without variance friction; the typed config closures are preserved inside.
 */
export interface SidebarEntity {
    parentKey: string
    kind: SidebarEntityKind
    icon?: ReactNode
    activeSourceAtom: Atom<SidebarEntitySource>
    getLabel: (ref: SidebarEntityRef) => string
    childLink: (ref: SidebarEntityRef, projectURL: string) => string
    childMatchLinks?: (ref: SidebarEntityRef, projectURL: string) => string[]
    emptyLabel?: string
    hideWhenEmpty?: boolean
    maxItems: number
    dragZone?: string
    showAllLink?: (projectURL: string) => string
    getIcon?: (ref: SidebarEntityRef) => ReactElement | null
    getTooltip?: (ref: SidebarEntityRef) => string | undefined
    getRowClassName?: (ref: SidebarEntityRef) => string | undefined
    getOnClick?: (ref: SidebarEntityRef) => () => void
    wrapRow?: (ref: SidebarEntityRef, node: ReactNode) => ReactElement
    getGroupKey?: (ref: SidebarEntityRef) => string
    ranksAtom?: Atom<ReadonlyMap<string, number>>
    groupsAtom?: Atom<{
        groups: SidebarEntityGroup[]
        collapsedKeys: string[]
        emptyLabel?: string
        reorder?: SidebarEntityReorder
    }>
    toggleGroupAtom?: WritableAtom<string[], [string], void>
    groupLabel?: (group: SidebarEntityGroup) => string
    groupAddLink?: (group: SidebarEntityGroup, projectURL: string) => SidebarGroupAdd | undefined
    groupEnter?: (group: SidebarEntityGroup, projectURL: string) => SidebarGroupEnter | undefined
    groupMaxItems?: (group: SidebarEntityGroup) => number | undefined
}
