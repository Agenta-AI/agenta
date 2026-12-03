import {useCallback, useMemo, useState} from "react"

import {createT, useT} from "@agenta/i18n"
import sessionsMobileListCatalog from "@agenta/i18n/catalogs/sessions.mobileList"
import type {SessionRowVm} from "@agenta/sessions/row"
import {useSessionFilterAtoms, useSessionPins, useSessionsList} from "@agenta/sessions/state"
import {SessionListLoadMore, type SessionMenuEntry} from "@agenta/sessions-ui"
import {LoadError} from "@agenta/ui/components/presentational"
import {SimpleTooltip} from "@agenta/ui/composed"
import {useMediaQuery} from "@agenta/ui/hooks"
import {
    LIST_COLUMN_WIDTH,
    ListTable,
    type ListTableColumn,
    type ListTableGroup,
} from "@agenta/ui/list-table"
import {Button} from "@agenta/ui/ui"
import {PlusIcon} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import {deriveSessionGroups, type SessionGrouping} from "./sessionListView"
import {SessionRowCells} from "./SessionRowCells"
import {SessionsNoMatch} from "./states/SessionsNoMatch"
import {useProjectHasSessions} from "./useProjectHasSessions"
import {useSessionTableTree} from "./useSessionTableTree"

const tNow = createT(sessionsMobileListCatalog)

/**
 * The columns, shared by the header row and every body row so the two can never drift.
 *
 * Identity takes twice the share of the reading columns; the kebab is fixed at the button's own
 * width so the reading columns keep their proportions.
 *
 * A phone drops the Agent column outright rather than scrolling it off. Four columns in 375px
 * left the title a dozen characters and pushed Updated past the edge, and a session's own name is
 * what a reader is looking for — the agent is already the default grouping, so on a narrow screen
 * the heading above the run says it once instead of every row repeating it.
 */
const SESSION_COLUMN: ListTableColumn = {
    key: "session",
    get label() {
        return tNow("sessions.mobileList.columnSession")
    },
    width: LIST_COLUMN_WIDTH.primary,
}
/**
 * Right-aligned, so the timestamp sits against the kebab at the row's end rather than floating in
 * the middle of its track — and the header follows its cells.
 *
 * Narrower on a phone. "13d ago" is the longest thing this column ever holds and it measures ~52px,
 * so 96 was 40px of air taken straight off the title, which is the one column that needed it.
 */
const updatedColumn = (width: string): ListTableColumn => ({
    key: "updated",
    get label() {
        return tNow("sessions.mobileList.columnUpdated")
    },
    width,
    headerClassName: "text-right",
})
const ACTIONS_COLUMN: ListTableColumn = {
    key: "actions",
    get label() {
        return tNow("sessions.mobileList.columnActions")
    },
    srOnly: true,
    width: "24px",
}
// Status earns a column where there is room for the word. On a phone it stays the dot beside the
// title: a column there would cost the title the width it needs to be a title.
const WIDE_COLUMNS: ListTableColumn[] = [
    SESSION_COLUMN,
    {
        key: "agent",
        get label() {
            return tNow("sessions.mobileList.agent")
        },
        width: LIST_COLUMN_WIDTH.name,
    },
    {
        key: "status",
        get label() {
            return tNow("sessions.mobileList.status")
        },
        width: LIST_COLUMN_WIDTH.secondary,
    },
    updatedColumn(LIST_COLUMN_WIDTH.time),
    ACTIONS_COLUMN,
]
const NARROW_COLUMNS: ListTableColumn[] = [
    SESSION_COLUMN,
    updatedColumn(LIST_COLUMN_WIDTH.timeCompact),
    ACTIONS_COLUMN,
]
/** The Sessions page of one agent: every row has that agent, so there is no Agent column. */
const LOCKED_AGENT_WIDE_COLUMNS = WIDE_COLUMNS.filter((column) => column.key !== "agent")

/** Tailwind's `sm`. Below it the Agent column goes; the minima then fit a 375px screen. */
const WIDE_QUERY = "(min-width: 640px)"
const WIDE_MIN_WIDTH = 650
const NARROW_MIN_WIDTH = 272

/** What the screen's `useSessionRowMenu` supplies — bound here, resolved there. */
export interface SessionRowVerbs {
    open: (vm: SessionRowVm) => void
    menuFor: (vm: SessionRowVm) => SessionMenuEntry[]
    onMenuSelect: (vm: SessionRowVm, key: string) => void
    onRenameRow: (vm: SessionRowVm, name: string) => Promise<boolean>
}

/**
 * The sessions list itself: the shared list state, cut into groups, in the frame the automations
 * table uses.
 *
 * Pins stay their own group at the top whatever the grouping is — a pin is an explicit request,
 * not a property to sort by — and only the rest is re-cut. `useSessionsList` already excludes
 * pinned rows from the main query, so nothing appears twice.
 */
export const SessionListTable = ({
    group,
    activityFloor,
    agentNames,
    agentNamesReady,
    verbs,
    onNewSession,
    onClearSearch,
    onResetView,
    lockedAgentId,
}: {
    group: SessionGrouping
    /** ISO floor from the Last activity facet; undefined = no bound. */
    activityFloor?: string
    /** Agent id → display name, for the group headings. A heading is a string, so it cannot
     *  resolve a name the way a row's `SessionAgentName` does. */
    agentNames: Map<string, string>
    /**
     * Whether that roster has arrived. Until it has, grouping by agent would label every run
     * "Unknown agent" — a confident claim about rows whose agent this client simply has not read
     * yet — so the list stays in one unlabelled run until it can name them.
     */
    agentNamesReady: boolean
    verbs: SessionRowVerbs
    /** Start a blank session with an agent — an agent heading's "+". */
    onNewSession?: (agentId: string) => void
    /** Undoes the SEARCH only — what a term that matched nothing needs. */
    onClearSearch: () => void
    /** Undoes every facet, the grouping and the search. */
    onResetView: () => void
    /** The Sessions page of one agent: the list shows only its sessions, and the table has no
     *  Agent column. */
    lockedAgentId?: string
}) => {
    const t = useT(sessionsMobileListCatalog)
    const list = useSessionsList({
        agentId: lockedAgentId,
        activityFloor,
        // Release contract: the human list hides automation runs; the Type filter's "Automation
        // runs" swaps in the automation policy. Same policies the desktop list passes.
        defaultPolicy: {origin: "exclude-trigger", expansions: []},
        automationPolicy: {origin: "trigger-only", expansions: ["trigger"]},
        hideChildSessions: true,
    })
    const {toggle: togglePin} = useSessionPins()
    // Picks the COLUMN SET, not a `display` value: header and body read one array. Asked as
    // "wide?" because the shared hook starts false before it reads the viewport, and a phone
    // is the common case here — the wide-first paint was visible.
    const narrow = !useMediaQuery(WIDE_QUERY)
    // The APPLIED term, not the field's draft: the empty state quotes what the rows were actually
    // queried for, so it can never name a search that has not run yet.
    const filterAtoms = useSessionFilterAtoms()
    const term = useAtomValue(filterAtoms.search).trim()
    // The filter's "Show sessions created by other sessions" brings them in, under their parent.
    const showChildSessions = useAtomValue(filterAtoms.showChildSessions)

    const probe = useProjectHasSessions(list.isEmpty && !list.isPlaceholder && !list.isPending)

    // Group headings carry a chevron, so it has to do something: collapsed keys, not a flag per
    // group, because the groups themselves come and go as the grouping changes.
    const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set())
    const toggleGroup = useCallback(
        (key: string) =>
            setCollapsed((current) => {
                const next = new Set(current)
                if (!next.delete(key)) next.add(key)
                return next
            }),
        [],
    )

    const groups = useMemo<ListTableGroup<SessionRowVm>[]>(() => {
        const cut = group === "agent" && !agentNamesReady ? "none" : group
        const out: ListTableGroup<SessionRowVm>[] = []
        for (const source of list.groups) {
            // Pins, and the ungrouped case, keep the headings `useSessionsList` decided —
            // "Pinned 3", "Recent", "Automation runs".
            if (source.key === "pinned" || cut === "none") {
                out.push({key: source.key, label: source.label ?? null, rows: source.rows})
                continue
            }
            // Namespaced: a derived key is an agent id or a date bucket, and one of those could
            // otherwise collide with "pinned" and fold two groups into one.
            for (const derived of deriveSessionGroups(source.rows, cut, agentNames))
                out.push({...derived, key: `${source.key}:${derived.key}`})
        }
        return out
    }, [agentNames, agentNamesReady, group, list.groups])
    const tree = useSessionTableTree({groups, enabled: showChildSessions})

    // Under agent grouping every row in a group shares the agent, so the first row names it.
    // Pins and "No agent yet" are not agents, and "Unknown agent" is one the roster no longer
    // lists (archived, deleted) — nothing to start a session with. None of them get a "+".
    const groupActions = useCallback(
        (run: ListTableGroup<SessionRowVm>) => {
            if (group !== "agent" || !onNewSession || run.key === "pinned") return null
            const agentId = run.rows[0]?.agentId
            const agent = agentId ? agentNames.get(agentId) : undefined
            if (!agentId || agent === undefined) return null
            return (
                <SimpleTooltip title={t("sessions.mobileList.newSessionWith", {agent})}>
                    <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={t("sessions.mobileList.newSessionWith", {
                            agent,
                        })}
                        className={`size-6 text-muted-foreground hover:text-foreground`}
                        onClick={() => onNewSession(agentId)}
                    >
                        <PlusIcon className="size-3.5" />
                    </Button>
                </SimpleTooltip>
            )
        },
        [agentNames, group, onNewSession, t],
    )

    if (list.isError)
        return (
            <LoadError framed title={t("sessions.mobileList.loadFailed")} onRetry={list.refetch} />
        )

    return (
        // Say that these rows are a previous query's while a new one resolves. Typing in the
        // search box mints a query per keystroke, so without this the list silently showed
        // results for what you typed a moment ago and looked settled doing it.
        <div aria-busy={list.isPlaceholder || undefined}>
            <div
                className={
                    list.isPlaceholder ? "opacity-50 transition-opacity" : "transition-opacity"
                }
            >
                <ListTable
                    columns={
                        narrow
                            ? NARROW_COLUMNS
                            : lockedAgentId
                              ? LOCKED_AGENT_WIDE_COLUMNS
                              : WIDE_COLUMNS
                    }
                    minWidth={narrow ? NARROW_MIN_WIDTH : WIDE_MIN_WIDTH}
                    // Sessions is the long list in this app — hundreds of rows, four screens of
                    // scrolling — so the column names have to stay put. Affordable here because
                    // the minima fit every width this page is read at, so the frame's own
                    // horizontal scroller was never doing anything.
                    stickyHeader
                    // The first rows sit right under the header line, as drawn (A02, A03).
                    flushFirstRows
                    // Compact for the same reason it is sticky: this is the long list.
                    density="compact"
                    // On a phone a row is a 44 px tap target (compact rows are 40 px).
                    // The page of one agent draws the light chevron on its headings (A02).
                    groupCaret={lockedAgentId ? "chevron" : "fill"}
                    loading={list.isPending}
                    groups={tree.groups}
                    rowKey={(vm) => vm.id}
                    onOpenRow={verbs.open}
                    collapsedKeys={collapsed}
                    onToggleGroup={toggleGroup}
                    className="pointer-coarse:[&_button[aria-expanded]:not([aria-haspopup])]:min-h-11"
                    groupActions={groupActions}
                    empty={
                        // Nothing while unsettled. An empty project gets the onboarding from the
                        // screen; the Sessions page of one agent shows this state too.
                        list.isPlaceholder || probe.pending ? null : (
                            <SessionsNoMatch
                                term={term || undefined}
                                onClear={term ? onClearSearch : onResetView}
                            />
                        )
                    }
                    renderRow={(vm) => (
                        <SessionRowCells
                            vm={vm}
                            narrow={narrow}
                            hideAgent={Boolean(lockedAgentId)}
                            entries={verbs.menuFor(vm)}
                            onMenuSelect={verbs.onMenuSelect}
                            onRenameRow={verbs.onRenameRow}
                            onTogglePin={togglePin}
                            treeRow={tree.rowOf.get(vm.id)}
                            onToggleTree={tree.toggle}
                        />
                    )}
                />
                {list.paging.hasNext ? (
                    <SessionListLoadMore
                        loading={list.paging.isLoadingNext}
                        onClick={list.paging.loadNext}
                    />
                ) : null}
            </div>
        </div>
    )
}
