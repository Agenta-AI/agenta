import {useCallback, useMemo, useState, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import {sidebarManualOrdersAtom, sidebarReorderActiveAtom} from "@agenta/navigation"
import {
    activeSessionFiltersAtomFamily,
    agentChatCountsAtom,
    closedSessionGroupsAtomFamily,
    groupMark,
    groupSessions,
    headingZone,
    limitSessions,
    loadOlderSessionsAtomFamily,
    retryPinnedSessionsAtomFamily,
    sessionFiltersAtomFamily,
    sessionMark,
    sessionZone,
    type SessionGroup,
    type SessionListData,
    type SidebarListGroup,
    type SidebarListSection,
    type SidebarListState,
    type SidebarListTail,
    type SidebarSessionItem,
} from "@agenta/navigation/sidebar"
import {atom, useAtomValue, useSetAtom} from "jotai"

import type {SidebarPlace} from "./place"
import {sessionHeadingIcon} from "./sessionHeadingIcon"
import {sessionRowKey} from "./sessionKeys"
import {sessionPath} from "./sessionPath"
import {SIDEBAR_FEATURES} from "./sidebarFeatures"
import {useNoMatchText} from "./useNoMatchText"
import {useAgentNames, useSessionHeadingText} from "./useSessionHeadingText"
import {useSessionTreeRows} from "./useSessionTreeRows"
import {useSessionVerbs} from "./useSessionVerbs"

/** The sessions an agent's heading shows, each with the ones it started; its own sidebar has all. */
const AGENT_SESSIONS = 4
const PINNED_KEY = "pinned"
const NO_GROUPS: SessionGroup[] = []
const NO_COUNTS = atom<ReadonlyMap<string, number>>(new Map<string, number>())

interface SessionSectionOptions {
    place: SidebarPlace
    /** The list's filters, closed headings and pages. */
    scope: string
    list: SessionListData
    /** Reads the list again after it failed. */
    onRetry: () => void
    openId: string | null
    /** The next page comes near the end of the scroll, or on a press. */
    paging: "scroll" | "press"
    /** The list's own control: its filter, or its search. */
    button?: ReactNode
    /** Search, for a phone's header. */
    search?: ReactNode
    /** The controls of an agent's heading. */
    headingActions?: (agentId: string, name: string) => Pick<SidebarListGroup, "add" | "enter">
}

/** A session list as the sidebar draws it: its headings, its rows, and the one state it is in. */
export const useSessionSection = ({
    place,
    scope,
    list: latest,
    onRetry,
    openId,
    paging,
    button,
    search,
    headingActions,
}: SessionSectionOptions): SidebarListSection | null => {
    const t = useT(sidebarCatalog)
    const filters = useAtomValue(sessionFiltersAtomFamily(scope))
    const active = useAtomValue(activeSessionFiltersAtomFamily(scope))
    const orders = useAtomValue(sidebarManualOrdersAtom)
    const closed = useAtomValue(closedSessionGroupsAtomFamily(scope))
    const toggleGroup = useSetAtom(closedSessionGroupsAtomFamily(scope))
    const loadOlder = useSetAtom(loadOlderSessionsAtomFamily(scope))
    const retryPinned = useSetAtom(retryPinnedSessionsAtomFamily(scope))
    const verbsOf = useSessionVerbs(place)
    const noMatchText = useNoMatchText()

    // Rows stand still under a drag: the engine measured them when it began.
    const dragging = useAtomValue(sidebarReorderActiveAtom)
    const [list, setList] = useState(latest)
    if (!dragging && list !== latest) setList(latest)

    // The agents' order is a request of its own: only headings of agents need it.
    const byAgent = filters.groupBy === "agent"
    const counts = useAtomValue(byAgent && list.kind !== "off" ? agentChatCountsAtom : NO_COUNTS)

    const sessions = list.kind === "ready" ? list.sessions : undefined
    const agentIds = useMemo(
        () => [
            ...new Set([
                ...(sessions ?? []).flatMap((session) => session.agentId ?? []),
                ...filters.agentIds,
            ]),
        ],
        [filters.agentIds, sessions],
    )
    const nameOf = useAgentNames(agentIds)
    const headingText = useSessionHeadingText(nameOf)

    const groups = useMemo(() => {
        if (!sessions) return NO_GROUPS
        const all = groupSessions(sessions, filters, Date.now(), {
            compareAgents: (a, b) =>
                (counts.get(b) ?? 0) - (counts.get(a) ?? 0) || nameOf(a).localeCompare(nameOf(b)),
            manual: orders,
        })
        return all.map((group) =>
            group.heading.kind === "agent"
                ? {...group, sessions: limitSessions(group.sessions, AGENT_SESSIONS, openId)}
                : group,
        )
    }, [counts, filters, nameOf, openId, orders, sessions])
    const placed = useMemo(
        () => new Set(groups.flatMap((group) => orders(sessionZone(group) ?? ""))),
        [groups, orders],
    )
    const {rowsOf, toggle} = useSessionTreeRows({
        groups,
        scope,
        openId,
        placed,
        enabled: SIDEBAR_FEATURES.sessionTree && filters.childSessions,
    })

    const {projectURL} = place
    const toGroup = useCallback(
        (group: SessionGroup): SidebarListGroup => {
            const {key, heading} = group
            const title = headingText(heading)
            const zone = sessionZone(group)
            const groupZone = headingZone(heading)
            return {
                key,
                title,
                icon: byAgent ? sessionHeadingIcon(heading) : null,
                mark: groupMark(group.sessions),
                open: !closed.includes(key),
                onToggle: () => toggleGroup(key),
                ...(heading.kind === "agent" ? headingActions?.(heading.agentId, title) : null),
                drag:
                    SIDEBAR_FEATURES.reorder && groupZone
                        ? {zone: groupZone, id: key, kind: "group"}
                        : undefined,
                rows: rowsOf(group).map((row): SidebarSessionItem => {
                    const session = row.item
                    const name = session.name ?? t("sidebar.untitled")
                    return {
                        key: sessionRowKey(session.sessionId),
                        title: name,
                        link: sessionPath(projectURL, session),
                        mark: sessionMark(session),
                        ...verbsOf(session, name),
                        tree:
                            row.depth || row.childCount
                                ? {row, onToggle: () => toggle(session.sessionId)}
                                : undefined,
                        drag:
                            SIDEBAR_FEATURES.reorder && zone
                                ? {zone, id: session.sessionId, kind: "row"}
                                : undefined,
                    }
                }),
            }
        },
        [
            byAgent,
            closed,
            headingActions,
            headingText,
            projectURL,
            rowsOf,
            t,
            toggle,
            toggleGroup,
            verbsOf,
        ],
    )

    // Apart from the state, which a poll makes again: the same rows draw nothing.
    const listGroups = useMemo(() => groups.map(toGroup), [groups, toGroup])

    const state = useMemo((): SidebarListState | null => {
        switch (list.kind) {
            case "off":
                return null
            case "loading":
                return {kind: "loading", icons: byAgent}
            case "failed":
                return {
                    kind: "failed",
                    text: t("sidebar.sessionsFailed"),
                    onRetry,
                    retrying: list.retrying,
                }
            case "ready": {
                const shown = [...listGroups]
                if (list.pins !== "ready") {
                    // Pins that did load stay, over the line that says the rest is missing.
                    const loaded = shown.at(0)?.key === PINNED_KEY ? shown.shift() : undefined
                    shown.unshift({
                        key: PINNED_KEY,
                        title: t("sidebar.heading.pinned"),
                        icon: byAgent ? sessionHeadingIcon({kind: "pinned"}) : null,
                        mark: null,
                        open: !closed.includes(PINNED_KEY),
                        onToggle: () => toggleGroup(PINNED_KEY),
                        rows: [],
                        ...loaded,
                        failure: {
                            text: t("sidebar.pinnedFailed"),
                            onRetry: retryPinned,
                            retrying: list.pins === "retrying",
                        },
                    })
                }
                if (!shown.length)
                    return active.length
                        ? {kind: "no-match", text: noMatchText(active, filters, nameOf)}
                        : {kind: "empty"}
                return {kind: "ready", groups: shown, tail: tailOf()}
            }
            default: {
                const unknown: never = list
                return unknown
            }
        }

        function tailOf(): SidebarListTail {
            if (list.kind !== "ready") return {kind: "none"}
            switch (list.paging) {
                case "end":
                    return {kind: "none"}
                case "loading":
                    return {kind: "loading"}
                case "failed":
                    return {
                        kind: "failed",
                        text: t("sidebar.olderFailed"),
                        onRetry: loadOlder,
                        retrying: false,
                    }
                case "more":
                    if (paging === "scroll") return {kind: "none"}
                    return {
                        kind: "more",
                        text: list.olderCount
                            ? t("sidebar.showOlder", {count: list.olderCount})
                            : t("sidebar.showOlderAny"),
                        onSelect: loadOlder,
                    }
                default: {
                    const unknown: never = list.paging
                    return unknown
                }
            }
        }
    }, [
        active,
        byAgent,
        closed,
        filters,
        list,
        listGroups,
        loadOlder,
        nameOf,
        noMatchText,
        paging,
        onRetry,
        retryPinned,
        t,
        toggleGroup,
    ])

    return useMemo(
        () =>
            state && {
                kind: "list",
                key: "sessions",
                state,
                action: button ? {button, active: active.length > 0} : undefined,
                search,
                onReachEnd:
                    paging === "scroll" && list.kind === "ready" && list.paging === "more"
                        ? loadOlder
                        : undefined,
            },
        [active.length, button, list, loadOlder, paging, search, state],
    )
}
