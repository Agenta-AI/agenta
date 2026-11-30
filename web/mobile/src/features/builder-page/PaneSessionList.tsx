import {useT} from "@agenta/i18n"
import agentSidebarCatalog from "@agenta/i18n/catalogs/agentSidebar"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import {sessionRowVm} from "@agenta/sessions/row"
import {timeAgo} from "@agenta/shared/utils"
import {LoadError} from "@agenta/ui/components/presentational"
import {SkeletonRows} from "@agenta/ui/composed"
import {Button, Spinner} from "@agenta/ui/ui"
import {Plus} from "@phosphor-icons/react"

import {cn} from "@/lib/utils"

import type {PaneSessionPick} from "./PaneSessions"

const ROW =
    "flex min-h-10 w-full cursor-pointer items-center gap-2 rounded-control border-0 bg-transparent px-2 text-left text-body text-foreground hover:bg-accent focus-visible:bg-accent h-auto justify-start font-normal"

/**
 * The Sessions pane tab's list: "New session" first, then the agent's latest sessions. A row opens
 * the session in the tab, with the list one step back.
 */
export const PaneSessionList = ({
    pick,
    onOpen,
    onNew,
}: {
    pick: PaneSessionPick
    onOpen: (sessionId: string) => void
    onNew: () => void
}) => {
    const t = useT(builderPageCatalog, agentSidebarCatalog)
    const {query, sessions} = pick
    let rest
    if (sessions.length === 0 && query.isPending) rest = <SkeletonRows count={6} className="px-2" />
    else if (sessions.length === 0 && query.isError)
        rest = (
            <LoadError
                framed
                title={t("builder.page.sessionsFailed")}
                onRetry={() => void query.refetch()}
            />
        )
    else if (sessions.length === 0)
        rest = (
            <p className="m-0 px-2 py-2 text-body text-muted-foreground">
                {t("builder.page.noSessions")}
            </p>
        )
    else
        rest = sessions.map((row) => {
            const vm = sessionRowVm(row, {pinned: false, pending: undefined})
            const current = row.session_id === pick.session?.session_id
            return (
                <Button
                    variant="ghost"
                    key={row.session_id}
                    type="button"
                    aria-current={current || undefined}
                    onClick={() => onOpen(row.session_id)}
                    className={cn(ROW, current && "bg-selected")}
                >
                    <span className="min-w-0 flex-1 truncate">{vm.title}</span>
                    {vm.status.status === "running" ? (
                        <Spinner className="size-3 shrink-0" />
                    ) : vm.activityAt ? (
                        <span className="shrink-0 text-meta text-muted-foreground tabular-nums">
                            {timeAgo(Date.parse(vm.activityAt))}
                        </span>
                    ) : null}
                </Button>
            )
        })
    return (
        <nav
            aria-label={t("builder.page.sessions")}
            data-testid="pane-session-list"
            className="flex h-full min-h-0 flex-col gap-0.5 overflow-y-auto px-2 py-2"
        >
            <Button
                variant="ghost"
                type="button"
                data-testid="pane-new-session"
                onClick={onNew}
                className={ROW}
            >
                <Plus aria-hidden size={16} className="shrink-0 text-muted-foreground" />
                {t("agentSidebar.newSession")}
            </Button>
            {rest}
        </nav>
    )
}
