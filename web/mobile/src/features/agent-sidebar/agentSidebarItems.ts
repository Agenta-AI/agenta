import {createElement, type ReactElement, type ReactNode} from "react"

import type {SidebarConfig} from "@agenta/navigation"
import type {SessionRowStatus} from "@agenta/sessions/row"
import type {SessionTreeRow} from "@agenta/sessions/tree"
import {
    SESSION_TREE_GEOMETRY,
    SessionTreeRowFrame,
    type SessionRowTarget,
    type SessionTree,
} from "@agenta/sessions-ui"
import {
    ArrowClockwiseIcon,
    BroadcastIcon,
    ChartLineUpIcon,
    ChatsIcon,
    LightningIcon,
    PlusIcon,
    SlidersHorizontalIcon,
} from "@phosphor-icons/react"

import {sessionStatusMark, withStatusMark, type SessionMark} from "../nav/sessionStatusMark"

import {agentPageHref, isAgentPageView, type AgentPageView} from "./agentPages"
import {dayGroupedRows} from "./dayGroups"

/** One session row of the agent sidebar: what the row draws and what its menu needs. */
export interface AgentSidebarSession extends SessionRowTarget {
    title: string
    /** ISO time of the last activity, for the day groups. */
    activityAt: string | null
    status: SessionRowStatus
    /** The session that started this one; null for one a person started. */
    parentId: string | null
    /** A turn is in flight (`flags.is_running`): the line to its parent pulses. */
    running: boolean
}

interface SidebarEntry {
    session: AgentSidebarSession
    row: SessionTreeRow<AgentSidebarSession> | null
    /** The day the entry sorts under: a tree's newest activity, so a tree is never split. */
    anchor: string | null
}

const newest = (a: string | null, b: string | null) =>
    !a ? b : !b ? a : Date.parse(b) > Date.parse(a) ? b : a

/**
 * The newest activity under each session, also of children a collapsed row hides: hiding them
 * must not move the tree to another day.
 */
const newestBelow = (sessions: readonly AgentSidebarSession[]) => {
    const kids = new Map<string, AgentSidebarSession[]>()
    for (const session of sessions) {
        if (!session.parentId) continue
        const list = kids.get(session.parentId)
        if (list) list.push(session)
        else kids.set(session.parentId, [session])
    }
    return (id: string): string | null => {
        let at: string | null = null
        const seen = new Set([id])
        const stack = [...(kids.get(id) ?? [])]
        while (stack.length > 0) {
            const kid = stack.pop()!
            // Bad data can make a cycle.
            if (seen.has(kid.sessionId)) continue
            seen.add(kid.sessionId)
            at = newest(at, kid.activityAt)
            stack.push(...(kids.get(kid.sessionId) ?? []))
        }
        return at
    }
}

/** Tree rows with the newest activity of their tree, for the day groups. */
const treeEntries = (
    rows: readonly SessionTreeRow<AgentSidebarSession>[],
    sessions: readonly AgentSidebarSession[],
): SidebarEntry[] => {
    const below = newestBelow(sessions)
    const entries: SidebarEntry[] = []
    let block: SidebarEntry[] = []
    const close = () => {
        const anchor = block.reduce<string | null>((at, entry) => newest(at, entry.anchor), null)
        for (const entry of block) entry.anchor = anchor
        entries.push(...block)
        block = []
    }
    for (const row of rows) {
        if (row.depth === 0 || row.detached) close()
        const anchor = row.collapsed
            ? newest(row.item.activityAt, below(row.id))
            : row.item.activityAt
        block.push({session: row.item, row, anchor})
    }
    close()
    return entries
}

type AgentSidebarText = (
    key:
        | "agentSidebar.newSession"
        | "agentSidebar.configuration"
        | "agentSidebar.channels"
        | "agentSidebar.analytics"
        | "agentSidebar.automations"
        | "agentSidebar.sessions"
        | "agentSidebar.seeAllSessions"
        | "agentSidebar.today"
        | "agentSidebar.yesterday"
        | "agentSidebar.earlier"
        | "agentSidebar.showOlderSessions"
        | "agentSidebar.showOlderSessionsShort"
        | "agentSidebar.loading"
        | "agentSidebar.loadError"
        | "agentSidebar.retry"
        | "agentSidebar.noSessionsMatch"
        | "agentSidebar.pinned",
    values?: {count: number},
) => string

const markOf = (status: SessionRowStatus): SessionMark =>
    status === "alive" ? "live" : status === "running" || status === "waiting" ? status : null

const AGENT_SIDEBAR_SESSIONS_KEY = "agent-sidebar-sessions"

const AGENT_SIDEBAR_NEW_SESSION_KEY = "agent-sidebar-new-session"

const agentSidebarSessionKey = (sessionId: string) => `agent-sidebar-session-${sessionId}`

/** The row that marks an agent page as the current one. */
const pageRowKey = (view: AgentPageView) =>
    view === "sessions" ? AGENT_SIDEBAR_SESSIONS_KEY : `agent-sidebar-${view}`

/** The agent page on screen, else the open session; one the full list lacks yet is "New session". */
export const agentSidebarSelectedKey = (
    query: Record<string, string | string[] | undefined>,
    agentId: string,
    /** The unfiltered, loaded list's session ids; null when the list cannot tell. */
    listed: ReadonlySet<string> | null,
): string | undefined => {
    if (query.agent_id === agentId && typeof query.view === "string")
        return isAgentPageView(query.view) ? pageRowKey(query.view) : undefined
    if (typeof query.session_id !== "string") return undefined
    if (query.agent === agentId && listed && !listed.has(query.session_id))
        return AGENT_SIDEBAR_NEW_SESSION_KEY
    return agentSidebarSessionKey(query.session_id)
}

/**
 * The rows of one agent's sidebar: `pages` is New session, Configuration, Channels and Analytics;
 * `sessions` is the "Sessions" row with its filter, the latest sessions grouped by day, and
 * "Show N older sessions" when the agent has more and no more pages load. `total` is null until
 * the count loads.
 */
export const agentSidebarItems = ({
    projectURL,
    agentId,
    newSessionHref,
    onNewSession,
    sessions,
    pinned = [],
    pinnedFailed = false,
    pinsLoading = false,
    onRetryPinned,
    total,
    onLoadMore,
    status = "ready",
    onRetry,
    t,
    phone = false,
    wrapSessionRow,
    sessionsActions,
    filtered = false,
    tree,
    pinnedGroupKeys,
}: {
    projectURL: string
    agentId: string
    /** Where "New session" links; a plain click runs `onNewSession` in its place. */
    newSessionHref: string
    onNewSession: () => void
    sessions: AgentSidebarSession[]
    /** This agent's pinned sessions: their own group above the day groups. While the tree shows,
     * the sessions below them follow them here, and the group is a tree of its own. */
    pinned?: AgentSidebarSession[]
    /** The pinned read, or the read below the pins, failed: the Pinned group says so, with Retry. */
    pinnedFailed?: boolean
    /** The pinned read has not answered yet: the list cannot say no session matches. */
    pinsLoading?: boolean
    onRetryPinned?: () => void
    total: number | "more" | null
    /** Loads the next page; set while more pages load, which fill the rail and follow the scroll. */
    onLoadMore?: () => void
    /** The session list's state. A failed refresh keeps the sessions it had. */
    status?: "loading" | "error" | "ready"
    /** Reads the session list again after a failed first load. */
    onRetry?: () => void
    t: AgentSidebarText
    /** The phone sheet: "Show older sessions" without the count, as the phone design writes it. */
    phone?: boolean
    /** The row menu and inline rename, as the main sidebar has them. */
    wrapSessionRow?: (
        session: SessionRowTarget,
        node: ReactNode,
        status?: ReactNode,
    ) => ReactElement
    /** The control at the right of the "Sessions" row: the filter. */
    sessionsActions?: ReactNode
    /** The filter menu narrows the list: an empty list says so, and the "older" row, which
     * opens the unfiltered Sessions page, is left out. */
    filtered?: boolean
    /** The session tree, when the filter shows child sessions: rows in tree order with guides. */
    tree?: SessionTree<AgentSidebarSession>
    /** With the tree: the rows of the Pinned group, the pins and the sessions below them. */
    pinnedGroupKeys?: ReadonlySet<string>
}): {pages: SidebarConfig[]; sessions: SidebarConfig} => {
    const sessionsHref = agentPageHref(projectURL, agentId, "sessions")
    const pageRow = (view: AgentPageView, title: string, icon: ReactNode): SidebarConfig => ({
        key: pageRowKey(view),
        title,
        icon,
        link: agentPageHref(projectURL, agentId, view),
        matchLinks: [],
        prefetch: false,
    })

    const entries: SidebarEntry[] = tree
        ? treeEntries(
              tree.rows.filter((row) => !pinnedGroupKeys?.has(row.id)),
              sessions,
          )
        : sessions.map((session) => ({session, row: null, anchor: session.activityAt}))
    const pinnedEntries: Pick<SidebarEntry, "session" | "row">[] = tree
        ? tree.rows
              .filter((row) => pinnedGroupKeys?.has(row.id))
              .map((row) => ({session: row.item, row}))
        : pinned.map((session) => ({session, row: null}))
    const toRow = ({session, row}: Pick<SidebarEntry, "session" | "row">): SidebarConfig => ({
        key: agentSidebarSessionKey(session.sessionId),
        title: session.title,
        tooltip: session.title,
        link: `${projectURL}/sessions/${session.sessionId}`,
        prefetch: false,
        // The state shows as a quiet mark on the right, as on the main sidebar.
        wrapRow: (node: ReactNode) => {
            const status = sessionStatusMark(markOf(session.status))
            const inner = wrapSessionRow
                ? wrapSessionRow(session, node, status)
                : withStatusMark(node, status)
            if (!row || !tree) return inner
            return createElement(SessionTreeRowFrame, {
                row,
                geometry: SESSION_TREE_GEOMETRY.rail,
                onToggle: tree.toggle,
                // Clear of the status mark and the kebab that float over the row's right edge.
                toggleClassName: wrapSessionRow ? "pointer-fine:mr-6" : undefined,
                children: inner,
            })
        },
    })
    const pinnedHeading: SidebarConfig = {
        key: "agent-sidebar-pinned",
        title: t("agentSidebar.pinned"),
        isGroupLabel: true,
    }
    const pinnedError: SidebarConfig[] = pinnedFailed
        ? [
              {
                  key: "agent-sidebar-pinned-error",
                  title: t("agentSidebar.loadError"),
                  disabled: true,
                  isPlaceholder: true,
              },
              {
                  key: "agent-sidebar-pinned-retry",
                  title: t("agentSidebar.retry"),
                  icon: createElement(ArrowClockwiseIcon, {size: 16}),
                  onClick: () => onRetryPinned?.(),
              },
          ]
        : []
    const rows: SidebarConfig[] = [
        // A failed read below the pins shows under the pins it failed for.
        ...(pinned.length || pinnedFailed
            ? [pinnedHeading, ...pinnedEntries.map(toRow), ...pinnedError]
            : []),
        ...dayGroupedRows(entries, {
            activityAt: (entry) => entry.anchor,
            keyPrefix: "agent-sidebar-day",
            label: (key) => t(`agentSidebar.${key}`),
            toRow,
        }),
    ]
    if (sessions.length === 0 && pinned.length === 0 && status === "loading")
        rows.push({
            key: "agent-sidebar-sessions-loading",
            title: t("agentSidebar.loading"),
            disabled: true,
            isLoading: true,
        })
    if (sessions.length === 0 && status === "error")
        rows.push(
            {
                key: "agent-sidebar-sessions-error",
                title: t("agentSidebar.loadError"),
                disabled: true,
                isPlaceholder: true,
            },
            {
                key: "agent-sidebar-sessions-retry",
                title: t("agentSidebar.retry"),
                icon: createElement(ArrowClockwiseIcon, {size: 16}),
                onClick: () => onRetry?.(),
            },
        )
    if (
        sessions.length === 0 &&
        pinned.length === 0 &&
        !pinsLoading &&
        !pinnedFailed &&
        status === "ready" &&
        filtered
    )
        rows.push({
            key: "agent-sidebar-sessions-none-match",
            title: t("agentSidebar.noSessionsMatch"),
            disabled: true,
            isPlaceholder: true,
        })
    const older = typeof total === "number" ? total - sessions.length : 0
    if (!filtered && !onLoadMore && (total === "more" || older > 0))
        rows.push({
            key: "agent-sidebar-older",
            title:
                phone || total === "more"
                    ? t("agentSidebar.showOlderSessionsShort")
                    : t("agentSidebar.showOlderSessions", {count: older}),
            link: sessionsHref,
            matchLinks: [],
            prefetch: false,
            rowClassName: "text-label text-muted-foreground",
        })

    return {
        pages: [
            {
                key: AGENT_SIDEBAR_NEW_SESSION_KEY,
                title: t("agentSidebar.newSession"),
                icon: createElement(PlusIcon, {size: 16}),
                link: newSessionHref,
                matchLinks: [],
                prefetch: false,
                // The shell skips modified clicks, so those still open the link in a new tab.
                onClick: (event) => {
                    event.preventDefault()
                    onNewSession()
                },
            },
            pageRow(
                "configuration",
                t("agentSidebar.configuration"),
                createElement(SlidersHorizontalIcon, {size: 16}),
            ),
            pageRow(
                "automations",
                t("agentSidebar.automations"),
                createElement(LightningIcon, {size: 16}),
            ),
            pageRow(
                "channels",
                t("agentSidebar.channels"),
                createElement(BroadcastIcon, {size: 16}),
            ),
            pageRow(
                "analytics",
                t("agentSidebar.analytics"),
                createElement(ChartLineUpIcon, {size: 16}),
            ),
        ],
        sessions: {
            key: AGENT_SIDEBAR_SESSIONS_KEY,
            title: t("agentSidebar.sessions"),
            tooltip: t("agentSidebar.seeAllSessions"),
            icon: createElement(ChatsIcon, {size: 16}),
            link: sessionsHref,
            matchLinks: [],
            prefetch: false,
            hideChildrenWhenCollapsed: true,
            // No caret: the filter is this group's control.
            alwaysOpen: true,
            scrollChildren: true,
            onReachEnd: onLoadMore,
            fillHeight: true,
            groupAction: sessionsActions,
            submenu: rows,
        },
    }
}
