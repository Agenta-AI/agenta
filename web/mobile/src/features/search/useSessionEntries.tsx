import {useMemo} from "react"

import {formatDate, useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import {sessionMark, type SidebarSession} from "@agenta/navigation/sidebar"
import {SessionMarkIcon, type SearchEntry} from "@agenta/navigation-ui/sidebar"
import {ChatsIcon} from "@phosphor-icons/react"

import {sessionHeadingIcon} from "../sidebar/sessionHeadingIcon"
import {sessionPath} from "../sidebar/sessionPath"
import {useAgentNames} from "../sidebar/useSessionHeadingText"

const DAY_MS = 86_400_000

const useDayText = () => {
    const t = useT(sidebarCatalog)
    return (activityAt: string | null) => {
        const at = Date.parse(activityAt ?? "")
        if (Number.isNaN(at)) return ""
        const midnight = (time: number) => new Date(time).setHours(0, 0, 0, 0)
        const days = Math.round((midnight(Date.now()) - midnight(at)) / DAY_MS)
        if (days <= 0) return t("sidebar.heading.today")
        if (days === 1) return t("sidebar.heading.yesterday")
        return formatDate(at, {month: "short", day: "numeric"})
    }
}

/** Sessions as rows of the search. `withAgent`: each has its agent's icon and name. */
export const useSessionEntries = (
    projectURL: string,
    sessions: readonly SidebarSession[],
    {withAgent}: {withAgent: boolean},
): SearchEntry[] => {
    const t = useT(sidebarCatalog)
    const dayText = useDayText()
    const agentIds = useMemo(
        () => [...new Set(sessions.flatMap((session) => session.agentId ?? []))],
        [sessions],
    )
    const nameOf = useAgentNames(agentIds)
    return sessions.map((session) => {
        const {agentId} = session
        const mark = sessionMark(session)
        return {
            key: session.sessionId,
            label: session.name ?? t("sidebar.untitled"),
            icon: withAgent ? (
                sessionHeadingIcon(agentId ? {kind: "agent", agentId} : {kind: "no-agent"})
            ) : (
                <ChatsIcon size={16} />
            ),
            note: withAgent && agentId ? nameOf(agentId) : undefined,
            end: (
                <>
                    {mark ? <SessionMarkIcon mark={mark} /> : null}
                    <span className="ag-sb-find-day">{dayText(session.activityAt)}</span>
                </>
            ),
            href: sessionPath(projectURL, session),
        }
    })
}
