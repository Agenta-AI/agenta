import {useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import {
    MAIN_SESSIONS_SCOPE,
    retrySessionsAtomFamily,
    sessionListAtomFamily,
    sessionMark,
} from "@agenta/navigation/sidebar"
import {
    MenuCaption,
    MenuFailure,
    MenuItem,
    MenuLoading,
    MenuNote,
    MenuPanel,
    MenuSeparator,
    SessionMarkIcon,
} from "@agenta/navigation-ui/sidebar"
import {ChatsIcon} from "@phosphor-icons/react"
import {useAtomValue, useSetAtom} from "jotai"

import {sessionPath} from "./sessionPath"

const RECENT = 4

const RecentSessions = ({projectURL}: {projectURL: string}) => {
    const t = useT(sidebarCatalog)
    const list = useAtomValue(sessionListAtomFamily(MAIN_SESSIONS_SCOPE))
    const retry = useSetAtom(retrySessionsAtomFamily(MAIN_SESSIONS_SCOPE))
    if (list.kind === "failed")
        return (
            <MenuFailure
                text={t("sidebar.sessionsFailed")}
                onRetry={retry}
                retrying={list.retrying}
            />
        )
    if (list.kind !== "ready") return <MenuLoading rows={RECENT} />
    if (!list.sessions.length) return <MenuNote>{t("sidebar.noSessions")}</MenuNote>
    const latest = [...list.sessions]
        .sort(
            (a, b) => (Date.parse(b.activityAt ?? "") || 0) - (Date.parse(a.activityAt ?? "") || 0),
        )
        .slice(0, RECENT)
    return latest.map((session) => {
        const mark = sessionMark(session)
        return (
            <MenuItem
                key={session.sessionId}
                icon={<span className="w-4 shrink-0" />}
                label={session.name ?? t("sidebar.untitled")}
                link={sessionPath(projectURL, session)}
                end={mark ? <SessionMarkIcon mark={mark} /> : null}
                className="font-normal"
            />
        )
    })
}

/** The Sessions icon of the closed sidebar: the latest sessions, and the way to all of them. */
export const SessionsFlyout = ({projectURL}: {projectURL: string}) => {
    const t = useT(sidebarCatalog)
    return (
        <MenuPanel label={t("sidebar.sessions")}>
            <MenuCaption>{t("sidebar.heading.recent")}</MenuCaption>
            <RecentSessions projectURL={projectURL} />
            <MenuSeparator />
            <MenuItem
                icon={<ChatsIcon size={16} />}
                label={t("sidebar.allSessions")}
                link={`${projectURL}/sessions`}
            />
        </MenuPanel>
    )
}
