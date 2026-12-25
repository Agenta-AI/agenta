import {useT} from "@agenta/i18n"
import agentSidebarCatalog from "@agenta/i18n/catalogs/agentSidebar"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import {sessionRowVm} from "@agenta/sessions/row"
import {timeAgo, firstReadFailed} from "@agenta/shared/utils"
import {EmptyRow, IconTile, ListGroup, ListRow, ListRowSkeleton} from "@agenta/ui/composed"
import {PaneBody, PaneInnerView} from "@agenta/ui/pane"
import {ChatCircle, Plus, WarningCircle} from "@phosphor-icons/react"

import type {PaneSessionPick} from "./PaneSessions"

const SESSIONS_DOCS = "https://docs.agenta.ai/reference/agents/sessions-and-turns"
const SKELETON_ROWS = 6

/** The agent's latest sessions, with "New session" in the header; a row opens its session. */
export const PaneSessionList = ({
    pick,
    agentName,
    onBack,
    onOpen,
    onNew,
}: {
    pick: PaneSessionPick
    agentName: string
    /** Leaves the sessions for the agent's configuration. */
    onBack: () => void
    onOpen: (sessionId: string) => void
    onNew: () => void
}) => {
    const t = useT(builderPageCatalog, agentSidebarCatalog)
    const {query, sessions} = pick
    let rows
    if (sessions.length === 0 && query.isPending && !firstReadFailed(query))
        rows = Array.from({length: SKELETON_ROWS}, (_, index) => (
            <ListRowSkeleton key={index} index={index} />
        ))
    else if (sessions.length === 0 && (query.isError || firstReadFailed(query)))
        rows = (
            <ListRow
                mark={<WarningCircle aria-hidden />}
                title={t("builder.page.sessionsFailed")}
                end={{
                    kind: "action",
                    label: t("builder.page.retry"),
                    onSelect: () => void query.refetch(),
                    busy: query.isFetching,
                }}
            />
        )
    else if (sessions.length === 0)
        rows = (
            <EmptyRow icon={<ChatCircle />} docsHref={SESSIONS_DOCS}>
                {t("builder.page.noSessions")}
            </EmptyRow>
        )
    else
        rows = sessions.map((row) => {
            const vm = sessionRowVm(row, {pinned: false, pending: undefined})
            return (
                <ListRow
                    key={row.session_id}
                    mark={
                        <IconTile size={24}>
                            <ChatCircle aria-hidden />
                        </IconTile>
                    }
                    title={vm.title}
                    selected={row.session_id === pick.session?.session_id}
                    onPick={() => onOpen(row.session_id)}
                    end={
                        vm.status.status === "running"
                            ? {kind: "running", label: t("builder.page.sessionRunning")}
                            : vm.activityAt
                              ? {kind: "value", text: timeAgo(Date.parse(vm.activityAt))}
                              : undefined
                    }
                />
            )
        })
    return (
        <PaneInnerView
            crumbs={[
                {
                    key: "agent",
                    title: {kind: "text", text: agentName},
                    onSelect: onBack,
                },
                {key: "sessions", title: {kind: "text", text: t("builder.page.sessions")}},
            ]}
            onBack={onBack}
            actions={[
                {
                    key: "new",
                    label: t("agentSidebar.newSession"),
                    icon: <Plus aria-hidden />,
                    display: "button",
                    onSelect: onNew,
                },
            ]}
        >
            <PaneBody>
                <ListGroup aria-label={t("builder.page.sessions")}>{rows}</ListGroup>
            </PaneBody>
        </PaneInnerView>
    )
}
