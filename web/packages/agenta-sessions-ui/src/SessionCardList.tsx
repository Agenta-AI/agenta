/**
 * THE session card list — the designed rows from the desktop Home card (status glyph + dot,
 * title, pending chip, agent name, activity, pin, context menu, subtitle), extracted so every
 * surface renders the same list with WORKING pinning instead of a lookalike. Data and grouping
 * come from `useSessionCardList` (waiting → pinned → recent) and `useSessionPins`; the host
 * supplies only its verbs: how a row opens, and its context-menu entries.
 */
import {useCallback, useMemo, useRef, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import sessionsRowsCatalog from "@agenta/i18n/catalogs/sessions.rows"
import {pendingGateLabel, type SessionRowVm} from "@agenta/sessions/row"
import {
    useSessionCardList,
    useSessionPins,
    type UseSessionCardListArgs,
} from "@agenta/sessions/state"
import type {SessionTreeRow} from "@agenta/sessions/tree"
import {timeAgo} from "@agenta/shared/utils"
import {SimpleTooltip} from "@agenta/ui/composed"
import {AutomationIcon} from "@agenta/ui/icons"
import {GlideList, SkeletonBlock, Spinner} from "@agenta/ui/ui"
import {ArrowRightIcon, ChatCircleIcon, ChatsIcon} from "@phosphor-icons/react"
import clsx from "clsx"
import {AnimatePresence, MotionConfig, motion} from "motion/react"

import {COMPACT_ROW_VARIANTS, ROW_VARIANTS, SESSION_SPRING} from "./assets/motion"
import InlineRenameInput from "./InlineRenameInput"
import {type SessionMenuEntry} from "./menu"
import {SessionAgentName} from "./SessionAgentName"
import {SessionAutomationKind} from "./SessionAutomationKind"
import {SessionPinButton} from "./SessionPinButton"
import {SessionRowContextMenu} from "./SessionRowContextMenu"
import {SESSION_TREE_GEOMETRY} from "./SessionTreeGuides"
import {SessionTreeRowFrame} from "./SessionTreeRowFrame"
import {useInlineRename} from "./useInlineRename"
import {useSessionTree} from "./useSessionTree"

export interface SessionCardListProps extends UseSessionCardListArgs {
    emptyText: string
    /** Open a row (host routing: playground session, mobile chat route…). */
    onOpenRow: (vm: SessionRowVm) => void
    /** The host's context-menu verbs for a row; omit for no menu (e.g. touch surfaces). */
    menuFor?: (vm: SessionRowVm) => SessionMenuEntry[]
    onMenuSelect?: (vm: SessionRowVm, key: string) => void
    /**
     * Persists a rename. Given this, a row renames IN PLACE from its context menu — the same edit
     * `SessionsListView` offers. Without it the "rename" key falls through to `onMenuSelect`,
     * where a host that cannot rename leaves the entry dead.
     */
    onRenameRow?: (vm: SessionRowVm, name: string) => Promise<boolean>
    /** Hide the per-row agent name (an agent-scoped list restates its heading otherwise). */
    showAgent?: boolean
    /** Touch surfaces have no hover: a card row keeps its pin visible. A compact row has no pin. */
    alwaysShowPin?: boolean
    /**
     * `card` is the designed Home row (glyph, subtitle, agent name, pin). `compact` is a menu row
     * (ROW-02): status icon, title, time; its context menu pins it.
     */
    density?: "card" | "compact"
    /** The row that is on screen — painted as the rail paints its selected entry. */
    activeRowId?: string
    /** Compact only: sessions an agent started sit under the session that started them. */
    tree?: boolean
}

/** The session menu's tree, for the rows it keeps collapsed. */
export const SESSION_MENU_TREE_LIST = "session-menu"

interface TreeItem {
    vm: SessionRowVm
    group: string
}
const treeItemId = (item: TreeItem) => item.vm.id
const treeItemParent = (item: TreeItem) => item.vm.stream.calling_session?.id
const treeItemRunning = (item: TreeItem) => Boolean(item.vm.stream.flags?.is_running)
const treeItemGroup = (item: TreeItem) => item.group
const treeItemTitle = (item: TreeItem) => item.vm.title

/** Title widths for the compact placeholder rows — uneven, so they read as names, not a bar chart. */
const COMPACT_SKELETON_TITLE_WIDTHS = ["w-[58%]", "w-[42%]", "w-[66%]", "w-[36%]", "w-[50%]"]

/**
 * The menu row's 16px icon: the Session term icon (ICON-05), a spinner while a turn runs, the
 * automation icon for a run; amber when it waits on you, ink while its sandbox is alive.
 */
const CompactStatusGlyph = ({vm}: {vm: SessionRowVm}) => {
    const {status} = vm.status
    if (status === "running") return <Spinner aria-hidden className="size-3.5" />
    const tone =
        status === "waiting"
            ? "text-[var(--ag-run-status-warning)]"
            : status === "alive"
              ? "text-foreground"
              : undefined
    if (vm.automation) return <AutomationIcon size={16} className={tone} />
    return <ChatsIcon size={16} className={tone} />
}

/** One row, and the owner of its rename state. A card row's pin toggles in place; the rest is the host's. */
const Row = ({
    vm,
    origin,
    showAgent,
    alwaysShowPin,
    compact,
    active,
    treeRow,
    onToggleTree,
    onOpenRow,
    onTogglePin,
    menuFor,
    onMenuSelect,
    onRenameRow,
}: {
    vm: SessionRowVm
    origin?: string
    showAgent: boolean
    alwaysShowPin: boolean
    compact: boolean
    active: boolean
    treeRow?: SessionTreeRow<TreeItem>
    onToggleTree: (id: string) => void
    onOpenRow: (vm: SessionRowVm) => void
    onTogglePin: (id: string) => void
    menuFor?: (vm: SessionRowVm) => SessionMenuEntry[]
    onMenuSelect?: (vm: SessionRowVm, key: string) => void
    onRenameRow?: (vm: SessionRowVm, name: string) => Promise<boolean>
}) => {
    const entries = menuFor?.(vm)
    // The phone hides the pin because the menu carries Pin/Unpin. A host that passes no menu, or
    // one without that entry, would otherwise leave the row with no way to pin at all.
    const menuHasPin = Boolean(entries?.some((entry) => "key" in entry && entry.key === "pin"))
    const onRename = useMemo(
        () => (onRenameRow ? (name: string) => onRenameRow(vm, name) : undefined),
        [onRenameRow, vm],
    )
    const titleRef = useRef<HTMLButtonElement>(null)
    const rename = useInlineRename({
        current: vm.title,
        onCommit: onRename ?? (async () => false),
        returnFocusRef: titleRef,
    })

    const onSelect = useCallback(
        (key: string) => {
            // Deferred, not run here: the editor must not mount inside the menu's focus trap.
            // See `SessionRowContextMenu`.
            if (key === "rename" && onRename) return () => rename.start()
            onMenuSelect?.(vm, key)
        },
        [onMenuSelect, onRename, rename, vm],
    )

    const row = compact ? (
        // A menu row (ROW-02): 32px, 8px sides, a 16px icon 8px from the text, 2px apart, so
        // it lines up with the menu's own New session and Sessions rows.
        <div
            onClick={() => onOpenRow(vm)}
            // The open session: the fill rests on it, same weight as the other rows.
            data-selected-row={active || undefined}
            className={clsx(
                "ag-menu-row group relative box-border flex h-8 w-full cursor-pointer select-none items-center gap-2 rounded-sm px-2 text-label text-foreground",
                // focus-ring-inset (focus.css) on the row while its title button has keyboard focus.
                "has-[button:focus-visible]:outline-2 has-[button:focus-visible]:-outline-offset-2 has-[button:focus-visible]:outline-solid has-[button:focus-visible]:outline-[var(--ring)]",
            )}
        >
            <SessionTreeRowFrame
                row={treeRow}
                geometry={SESSION_TREE_GEOMETRY.menu}
                onToggle={onToggleTree}
                className="gap-2"
            >
                <span className="flex min-w-0 flex-1 items-center gap-2">
                    <SimpleTooltip title={vm.status.label}>
                        <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
                            <CompactStatusGlyph vm={vm} />
                        </span>
                    </SimpleTooltip>
                    {rename.renaming ? (
                        <span
                            className="flex min-w-0 flex-1 items-center"
                            onClick={(event) => event.stopPropagation()}
                        >
                            <InlineRenameInput
                                rename={rename}
                                className="h-6 w-full min-w-0 rounded border border-solid border-border bg-background px-1 text-label leading-6 text-foreground outline-none [font-family:inherit] focus-ring-field"
                            />
                        </span>
                    ) : (
                        <button
                            ref={titleRef}
                            type="button"
                            onClick={(event) => {
                                event.stopPropagation()
                                onOpenRow(vm)
                            }}
                            className="flex min-w-0 cursor-pointer items-center gap-2 border-0 bg-transparent p-0 text-left text-inherit outline-none [font-family:inherit] [font-weight:inherit]"
                        >
                            <span className="min-w-0 truncate" title={vm.title}>
                                {vm.title}
                            </span>
                            {vm.automation ? (
                                <SessionAutomationKind kind={vm.automation.kind} />
                            ) : null}
                        </button>
                    )}
                    {/* No pin here: the row's context menu pins it. No gate chip: the amber dot and the group heading already say it is waiting. */}
                    <span className="ml-auto shrink-0 text-meta leading-none text-muted-foreground">
                        {vm.activityAt ? timeAgo(Date.parse(vm.activityAt)) : "—"}
                    </span>
                </span>
            </SessionTreeRowFrame>
        </div>
    ) : (
        // A plain container, not a button: descendants of a button role are presentational, and
        // the pin nested inside one was keyboard-unreachable. The TITLE button is the open action;
        // on a phone its touch area is the whole row, so the target is the row's height.
        <div
            onClick={() => onOpenRow(vm)}
            className="group box-border flex w-full pointer-coarse:relative cursor-pointer items-start gap-3 border-0 border-b border-solid border-border-muted bg-transparent px-2 py-3 text-left hover:bg-accent"
        >
            {/* A glyph for the KIND of row, with the status as a dot on its shoulder — the automation
                icon and the chat bubble separate automation runs from conversations without a heading. */}
            <SimpleTooltip title={vm.status.label}>
                <span className="relative mt-0.5 flex shrink-0 text-muted-foreground">
                    {origin ? <AutomationIcon size={18} /> : <ChatCircleIcon size={18} />}
                    <span
                        className={`absolute -right-0.5 -top-0.5 h-2 w-2 rounded-round border border-solid border-background ${vm.status.dotClassName} ${
                            vm.status.pulse ? "motion-safe:animate-pulse" : ""
                        }`}
                    />
                </span>
            </SimpleTooltip>

            {/* The editor REPLACES the open button rather than sitting inside it: an input is not
                allowed inside a button, and a click in it would otherwise open the session. */}
            {rename.renaming ? (
                <span
                    className="flex min-w-0 flex-1 items-center"
                    onClick={(event) => event.stopPropagation()}
                >
                    <InlineRenameInput
                        rename={rename}
                        className="h-6 w-full min-w-0 rounded border border-solid border-border bg-background px-1 text-label leading-6 text-foreground outline-none [font-family:inherit] focus-ring-field"
                    />
                </span>
            ) : (
                <button
                    ref={titleRef}
                    type="button"
                    onClick={(event) => {
                        event.stopPropagation()
                        onOpenRow(vm)
                    }}
                    className="flex min-w-0 flex-1 cursor-pointer flex-col gap-1 border-0 bg-transparent p-0 text-left pointer-coarse:after:absolute pointer-coarse:after:inset-0 pointer-coarse:after:content-['']"
                >
                    <span className="flex w-full min-w-0 items-center gap-2">
                        <span className="min-w-0 flex-1 truncate text-body font-medium text-foreground">
                            {vm.title}
                        </span>
                        {/* An automation row IS its schedule/subscription — the kind is what tells it
                        apart from a conversation you started (#5927). Matches SessionRow. */}
                        {vm.automation ? <SessionAutomationKind kind={vm.automation.kind} /> : null}
                    </span>
                    {/* What actually happened, so deciding whether to reopen a session doesn't mean
                    opening it. Absent when the title is already the message. */}
                    {vm.subtitle ? (
                        <span className="w-full truncate text-label text-muted-foreground">
                            {vm.subtitle}
                        </span>
                    ) : null}
                </button>
            )}

            {/* h-5 = the title's line box, so the trailing controls centre on the TITLE rather
                than on a row whose height the subtitle decides. */}
            {/* Positioned on a phone, so the title's row-wide area stays under these controls. */}
            <div className="flex h-5 shrink-0 items-center gap-1 pointer-coarse:relative sm:gap-2">
                {/* Quiet chip: the amber urgency lives on the dot; this states WHAT is asked. */}
                {vm.status.chipLabel ? (
                    <span className="shrink-0 rounded bg-secondary px-1.5 py-0.5 text-meta leading-none text-muted-foreground">
                        {pendingGateLabel(vm.pending?.kinds)}
                    </span>
                ) : null}
                {/* Hidden on a phone: with the chip, time and pin all shrink-0, this 96px column
                    starved the title to 0px. The agent overview already proves the row reads fine
                    without it — it passes showAgent={false}. */}
                {showAgent ? (
                    <span className="hidden w-24 shrink-0 truncate text-right sm:block">
                        <SessionAgentName agentId={vm.agentId} />
                    </span>
                ) : null}
                <span className="w-16 shrink-0 text-right text-meta text-muted-foreground">
                    {vm.activityAt ? timeAgo(Date.parse(vm.activityAt)) : "—"}
                </span>
                {/* Phone-hidden, like SessionRow, but only where the menu can stand in for it. */}
                <SessionPinButton
                    pinned={vm.isPinned}
                    onToggle={() => onTogglePin(vm.id)}
                    revealOnHover={!alwaysShowPin}
                    className={menuHasPin ? "hidden sm:block" : undefined}
                />
            </div>
        </div>
    )

    return (
        <motion.div
            // Position only, never size: these rows live in a resizable pane, and a full `layout`
            // projects each row's box from a stale snapshot on every resize tick — children get
            // scale-corrected and this wrapper's `overflow-hidden` then CLIPS them at the old
            // width. Width has to come straight from CSS; the enter/exit height + gap collapse
            // below is what the animation is actually for.
            layout="position"
            variants={compact ? COMPACT_ROW_VARIANTS : ROW_VARIANTS}
            initial="initial"
            animate="animate"
            exit="exit"
            className={clsx("overflow-hidden", compact && "pb-1")}
        >
            <SessionRowContextMenu entries={entries} onSelect={onSelect}>
                {row}
            </SessionRowContextMenu>
        </motion.div>
    )
}

export const SessionCardList = ({
    emptyText,
    onOpenRow,
    menuFor,
    onMenuSelect,
    onRenameRow,
    showAgent,
    alwaysShowPin = false,
    density = "card",
    activeRowId,
    tree: treeOn = false,
    ...listArgs
}: SessionCardListProps) => {
    const t = useT(sessionsRowsCatalog)
    const compact = density === "compact"
    const List = compact ? GlideList : "div"
    const list = useSessionCardList(listArgs)
    const {toggle: togglePin} = useSessionPins()
    // An agent-scoped list is already one agent's — naming it on every row restates the heading.
    const resolvedShowAgent = showAgent ?? !listArgs.agentId
    const treeItems = useMemo(
        () =>
            list.groups.flatMap((group) =>
                group.rows.map((vm): TreeItem => ({vm, group: group.key})),
            ),
        [list.groups],
    )
    const tree = useSessionTree({
        items: treeItems,
        id: treeItemId,
        parentId: treeItemParent,
        running: treeItemRunning,
        title: treeItemTitle,
        list: SESSION_MENU_TREE_LIST,
        groupOf: treeItemGroup,
        enabled: treeOn && compact,
        focusId: activeRowId,
    })
    const treeRows = useMemo(() => {
        const byGroup = new Map<string, SessionTreeRow<TreeItem>[]>()
        for (const row of tree.rows) {
            const rows = byGroup.get(row.item.group)
            if (rows) rows.push(row)
            else byGroup.set(row.item.group, [row])
        }
        return byGroup
    }, [tree.rows])
    const flat = useMemo(
        () =>
            list.groups.flatMap((group): ReactNode[] => [
                ...(group.label
                    ? [
                          <motion.p
                              key={`${group.key}-heading`}
                              layout
                              variants={ROW_VARIANTS}
                              initial="initial"
                              animate="animate"
                              exit="exit"
                              // Sticky so the group a row belongs to stays named while you scroll
                              // past it. `bg-inherit` rather than a fixed token: this list renders
                              // on the popover's elevated surface, the chat pane's raised one and
                              // the page's plain one, and a hardcoded colour would band on two of
                              // the three. Inert wherever the container does not scroll.
                              className={clsx(
                                  "bg-inherit sticky z-10 m-0 overflow-hidden pb-1 pt-1 text-meta text-muted-foreground",
                                  "px-2",
                              )}
                              // Pins BELOW the host's own sticky header rather than on top of it:
                              // two sticky elements both at `top-0` in one scroller pin to the
                              // same line and simply overlap. A host with a header of its own
                              // publishes its MEASURED height as `--ag-panel-header-h`; the 0px
                              // fallback is the bare top, for a host without one (the popover,
                              // the full sessions list).
                              style={{top: "var(--ag-panel-header-h, 0px)"}}
                          >
                              {group.label}
                          </motion.p>,
                      ]
                    : []),
                ...(treeRows.get(group.key) ?? []).map((treeRow) => (
                    <Row
                        key={treeRow.id}
                        vm={treeRow.item.vm}
                        treeRow={treeOn && compact ? treeRow : undefined}
                        onToggleTree={tree.toggle}
                        origin={listArgs.policy?.origin === "trigger-only" ? "trigger" : undefined}
                        showAgent={resolvedShowAgent}
                        alwaysShowPin={alwaysShowPin}
                        compact={compact}
                        active={treeRow.id === activeRowId}
                        onOpenRow={onOpenRow}
                        onTogglePin={togglePin}
                        menuFor={menuFor}
                        onMenuSelect={onMenuSelect}
                        onRenameRow={onRenameRow}
                    />
                )),
            ]),
        [
            list.groups,
            treeRows,
            treeOn,
            tree.toggle,
            listArgs.policy?.origin === "trigger-only" ? "trigger" : undefined,
            resolvedShowAgent,
            alwaysShowPin,
            compact,
            activeRowId,
            onOpenRow,
            togglePin,
            menuFor,
            onMenuSelect,
            onRenameRow,
        ],
    )

    if (list.isPending) {
        // Compact: the menu row's geometry — 32px, icon, title, time — so the rows land on
        // the placeholder without a shift.
        if (compact) {
            return (
                <div className="flex flex-col" aria-busy>
                    {COMPACT_SKELETON_TITLE_WIDTHS.map((width) => (
                        <div key={width} className="mb-0.5 flex h-8 items-center gap-2 px-2">
                            <SkeletonBlock active shape="mark" className="size-4 shrink-0" />
                            <SkeletonBlock active className={clsx("h-3", width)} />
                            <SkeletonBlock active className="ml-auto h-3 w-12 shrink-0" />
                        </div>
                    ))}
                </div>
            )
        }
        return (
            <div className="flex flex-col gap-2 px-2 py-2">
                {[0, 1, 2, 3].map((i) => (
                    // SkeletonBlock (one bar), NOT the Skeleton COMPOSITE: that renders antd's
                    // title + 3 paragraph rows at 38/100/100/61% with UA margins, and the `h-6`
                    // lands on its flex root, so ~100px of bars were crammed into 24px and
                    // overlapped. Four of them read as a staircase of half-drawn bars.
                    <SkeletonBlock active key={i} className="h-6 w-full" />
                ))}
            </div>
        )
    }

    return (
        <MotionConfig transition={SESSION_SPRING} reducedMotion="user">
            {/* `bg-inherit` so the sticky group headings below have an opaque surface to inherit:
                without it they resolve to transparent and rows scroll visibly THROUGH them. The
                host states the real colour on the scroll container; this only passes it down. */}
            <List className="bg-inherit flex grow flex-col">
                {/* Flat children: AnimatePresence tracks direct keyed children, so the headings
                    and rows must not hide inside fragments or exits are lost. */}
                <AnimatePresence initial={false}>{flat}</AnimatePresence>
                {list.isEmpty ? (
                    <p className="m-0 flex grow items-center px-2 py-3 text-label text-muted-foreground">
                        {emptyText}
                    </p>
                ) : null}
                {list.canShowMore ? (
                    <button
                        type="button"
                        onClick={list.showMore}
                        className="flex cursor-pointer items-center gap-1 border-0 bg-transparent px-2 py-2 text-left text-label text-primary"
                    >
                        {t("sessions.rows.showMore")}
                        <ArrowRightIcon size={12} />
                    </button>
                ) : null}
            </List>
        </MotionConfig>
    )
}
