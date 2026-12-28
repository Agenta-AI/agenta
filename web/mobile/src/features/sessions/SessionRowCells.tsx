import {useCallback, useMemo, useRef, type MouseEvent as ReactMouseEvent} from "react"
import type {ReactNode} from "react"

import {AgentChip} from "@agenta/entity-ui/agent"
import {useT} from "@agenta/i18n"
import sessionsMobileListCatalog from "@agenta/i18n/catalogs/sessions.mobileList"
import type {SessionRowStatusMeta, SessionRowVm} from "@agenta/sessions/row"
import {
    InlineRenameInput,
    SessionAgentName,
    SESSION_TREE_GEOMETRY,
    sessionMenuAccess,
    SessionTreeRowFrame,
    useInlineRename,
    useSessionTreeStartedBy,
    type SessionTreeFrameRow,
    type SessionMenuEntry,
} from "@agenta/sessions-ui"
import {userAtom} from "@agenta/shared/state"
import {timeAgo} from "@agenta/shared/utils"
import {IconTile, SimpleTooltip} from "@agenta/ui/composed"
import {AutomationIcon} from "@agenta/ui/icons"
import {Button} from "@agenta/ui/ui"
import {ArrowBendDownRight, ChatCircle, PencilSimple, PushPin} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import {cn} from "@/lib/utils"

import {SessionRowMenu} from "./SessionRowMenu"

const noop = () => undefined

/** Archived is a state the reader chose. The kebab keeps full weight; unarchiving lives there. */
const FADED = "opacity-60"

/** A row's inline verb. Local rather than `SessionPinButton`, which carries a tooltip. */
const RowActionButton = ({
    label,
    onClick,
    children,
}: {
    label: string
    onClick: () => void
    children: ReactNode
}) => (
    <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label={label}
        onClick={onClick}
        // 20px box (icon-xs is 24) so the row keeps its height; the ::after is the hit extender.
        className="relative size-5 rounded-sm text-muted-foreground after:absolute after:inset-[-10px] after:content-[''] hover:text-foreground [@media(hover:hover)]:after:inset-[-4px] [&_svg:not([class*='size-'])]:size-3.5"
    >
        {children}
    </Button>
)

/** The Status column's dot: filled while something is happening, a hollow ring when not. */
const StatusDot = ({status}: {status: SessionRowStatusMeta}) => {
    const live = status.status === "waiting" || status.status === "running"
    return (
        <span
            aria-hidden
            className={cn(
                "box-border size-2 shrink-0 rounded-round border border-solid",
                live ? `${status.dotClassName} border-transparent` : "border-border",
            )}
        />
    )
}

const ACTIVE_STATUSES = new Set<SessionRowStatusMeta["status"]>(["waiting", "running", "alive"])

/**
 * The row's mark: what KIND of session, with its status on the shoulder. The glyph is the pair
 * the Type facet offers. The dot is solid in every state (a hollow ring would be a ring inside a
 * ring at this size), takes the Status column's hue, and pulses while live.
 */
const KindIcon = ({vm}: {vm: SessionRowVm}) => {
    const t = useT(sessionsMobileListCatalog)
    const Glyph = vm.isAutomation ? AutomationIcon : ChatCircle
    return (
        <span
            role="img"
            aria-label={t(
                vm.isAutomation
                    ? "sessions.mobileList.kindAutomation"
                    : "sessions.mobileList.kindChat",
                {status: vm.status.label},
            )}
            title={vm.status.label}
            className="relative flex shrink-0"
        >
            {/* A 24px Mark, the one-line row's size (ROW rule), like every list's first cell. */}
            <IconTile size={24} aria-hidden>
                <Glyph aria-hidden />
            </IconTile>
            {/* Only an active session gets the dot; a calm one (idle, ended) shows none. */}
            {ACTIVE_STATUSES.has(vm.status.status) ? (
                <span
                    aria-hidden
                    className={cn(
                        "absolute -right-0.5 -top-0.5 size-1.5 rounded-round ring-2 ring-background",
                        vm.status.dotClassName,
                        vm.status.pulse && "motion-safe:animate-pulse",
                    )}
                />
            ) : null}
        </span>
    )
}

/**
 * One session row's cells, in column order. A component, not a render function, because the row
 * owns the inline rename that both the pencil and the kebab drive; the boundary adds no DOM, so
 * the cells stay direct children of the table's grid.
 */
export const SessionRowCells = ({
    vm,
    narrow,
    hideAgent = false,
    entries,
    onMenuSelect,
    onRenameRow,
    onTogglePin,
    treeRow,
    onToggleTree = noop,
}: {
    vm: SessionRowVm
    /** Below `sm` the table drops the Status and Agent columns — see `SessionListTable`. */
    narrow: boolean
    /** The Sessions page of one agent has no Agent column. */
    hideAgent?: boolean
    /** The shared verbs for this row, from `useSessionRowMenu`. */
    entries: SessionMenuEntry[]
    onMenuSelect: (vm: SessionRowVm, key: string) => void
    onRenameRow: (vm: SessionRowVm, name: string) => Promise<boolean>
    onTogglePin: (sessionId: string) => void
    /** The row's place in the session tree, while the table draws one. */
    treeRow?: SessionTreeFrameRow
    onToggleTree?: (sessionId: string) => void
}) => {
    const t = useT(sessionsMobileListCatalog)
    const startedByOf = useSessionTreeStartedBy()
    // Tree off: every child session has the mark. On: only a row not drawn under its parent.
    const showChildMark =
        vm.isChildSession && (!treeRow || treeRow.detached || treeRow.startedBy !== null)
    const childMark = (treeRow && startedByOf(treeRow)) ?? t("sessions.mobileList.childSessionMark")
    const onCommit = useCallback((name: string) => onRenameRow(vm, name), [onRenameRow, vm])
    const menuRef = useRef<HTMLButtonElement>(null)
    const rename = useInlineRename({current: vm.title, onCommit, returnFocusRef: menuRef})

    const onSelect = useCallback(
        (key: string) => {
            // Deferred, not run here: the editor must not mount inside the menu's focus trap.
            if (key === "rename") return () => rename.start()
            onMenuSelect(vm, key)
        },
        [onMenuSelect, rename, vm],
    )

    // The row opens the session; every control on it has to say so itself.
    const swallow = useCallback((event: ReactMouseEvent) => event.stopPropagation(), [])

    // `useSessionActions` drops rename and pin for an archived row; the inline pair follows it.
    const archived = Boolean(vm.stream.archived_at)
    const me = useAtomValue(userAtom)
    const notOwner =
        sessionMenuAccess({ownerUserId: vm.stream.owner_user_id ?? null}, me?.id) === "member"
    const updated = useMemo(
        () => (vm.activityAt ? timeAgo(Date.parse(vm.activityAt)) : "—"),
        [vm.activityAt],
    )

    return (
        <>
            <span
                className={cn("relative flex min-w-0 items-center self-stretch", archived && FADED)}
            >
                <SessionTreeRowFrame
                    row={treeRow}
                    geometry={SESSION_TREE_GEOMETRY.table}
                    onToggle={onToggleTree}
                >
                    <span className="flex min-w-0 flex-1 items-center gap-3">
                        <KindIcon vm={vm} />
                        {rename.renaming ? (
                            <span className="min-w-0 flex-1" onClick={swallow}>
                                {/* Preflight is off, so the border and font are stated. `focus`, not
                                    `focus-visible`: the editor is focused the moment it mounts. */}
                                <InlineRenameInput
                                    rename={rename}
                                    className="h-6 w-full min-w-0 rounded-md border border-solid border-border bg-background px-2 text-body leading-none text-foreground outline-none transition-colors [font-family:inherit] selection:bg-primary selection:text-primary-foreground focus-ring-field"
                                />
                            </span>
                        ) : (
                            <>
                                <span
                                    className="min-w-0 truncate text-body font-medium text-foreground"
                                    title={vm.title}
                                >
                                    {vm.title}
                                </span>
                                {showChildMark ? (
                                    <SimpleTooltip title={childMark}>
                                        <span
                                            role="img"
                                            aria-label={childMark}
                                            className="flex shrink-0 text-muted-foreground"
                                        >
                                            <ArrowBendDownRight size={12} aria-hidden />
                                        </span>
                                    </SimpleTooltip>
                                ) : null}
                                {archived ? null : (
                                    <span
                                        // Revealed on the ROW's hover, and gone below `sm` where the pair
                                        // would cost the title 60px it cannot spare. The kebab has both.
                                        className="hidden shrink-0 items-center gap-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100 sm:flex"
                                        onClick={swallow}
                                        onKeyDown={(event) => event.stopPropagation()}
                                    >
                                        {/* The reveal is the wrapper's, not each button's. */}
                                        <RowActionButton
                                            label={
                                                vm.isPinned
                                                    ? t("sessions.mobileList.unpinSession")
                                                    : t("sessions.mobileList.pinSession")
                                            }
                                            onClick={() => onTogglePin(vm.id)}
                                        >
                                            {/* One control: a pinned row keeps the same pin, filled. */}
                                            <PushPin
                                                size={14}
                                                weight={vm.isPinned ? "fill" : undefined}
                                            />
                                        </RowActionButton>
                                        {/* Renaming an owned chat is its owner's verb. */}
                                        {notOwner ? null : (
                                            <RowActionButton
                                                label={t("sessions.mobileList.renameSession")}
                                                onClick={rename.start}
                                            >
                                                <PencilSimple size={14} />
                                            </RowActionButton>
                                        )}
                                    </span>
                                )}
                            </>
                        )}
                    </span>
                </SessionTreeRowFrame>
            </span>

            {narrow || hideAgent ? null : vm.agentId ? (
                <span className={cn("flex min-w-0 items-center gap-1.5", archived && FADED)}>
                    {/* The agent's own mark, not a generic robot — the same tile the automations
                        table and the agent picker draw. */}
                    <AgentChip workflowId={vm.agentId} box="size-5" glyph={13} />
                    <SessionAgentName agentId={vm.agentId} />
                </span>
            ) : (
                <SessionAgentName agentId={null} />
            )}

            {narrow ? null : (
                // A dot and a coloured word, never a pill: the column is read down, and a stack
                // of pills reads as a stack of buttons. Same shape the automations table uses.
                <span className={cn("flex min-w-0 items-center gap-1.5", archived && FADED)}>
                    <StatusDot status={vm.status} />
                    <span className={cn("truncate text-body-sm", vm.status.textClassName)}>
                        {vm.status.label}
                    </span>
                </span>
            )}

            <span
                className={cn(
                    "truncate text-right text-meta tabular-nums text-muted-foreground",
                    archived && FADED,
                )}
            >
                {updated}
            </span>

            <span className="flex justify-end" onClick={swallow}>
                <SessionRowMenu
                    triggerRef={menuRef}
                    entries={entries}
                    onSelect={onSelect}
                    label={vm.title || t("sessions.mobileList.untitledSession")}
                />
            </span>
        </>
    )
}
