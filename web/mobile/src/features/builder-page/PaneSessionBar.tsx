import {useState} from "react"

import type {SessionStream} from "@agenta/entities/session"
import {useT} from "@agenta/i18n"
import agentSidebarCatalog from "@agenta/i18n/catalogs/agentSidebar"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import {sessionRowVm} from "@agenta/sessions/row"
import {Button, MENU_ITEM, Popover, PopoverContent, PopoverTrigger, Spinner} from "@agenta/ui/ui"
import {CaretDown, Plus} from "@phosphor-icons/react"

import {cn} from "@/lib/utils"

import type {PaneSessionPick} from "./PaneSessions"

/** A session's title, with a spinner while it runs (ICON-02: one mark at most). */
const sessionLabel = (session: SessionStream, withStatus: boolean) => {
    const vm = sessionRowVm(session, {pinned: false, pending: undefined})
    return (
        <>
            <span className="min-w-0 flex-1 truncate text-left">{vm.title}</span>
            {withStatus && vm.status.status === "running" ? (
                <Spinner className="size-3 shrink-0" />
            ) : null}
        </>
    )
}

/**
 * The Sessions pane tab's own row under the tabs (B07, B08): the session picker at full width
 * and "New session", which shows a blank session of this agent in the pane.
 */
export const PaneSessionBar = ({pick}: {pick: PaneSessionPick}) => {
    const t = useT(builderPageCatalog, agentSidebarCatalog)
    const [open, setOpen] = useState(false)
    const current = pick.session
    return (
        <div
            data-testid="pane-session-bar"
            className="flex h-12 shrink-0 items-center gap-2 bg-muted px-3"
        >
            {current ? (
                <Popover open={open} onOpenChange={setOpen}>
                    <PopoverTrigger asChild>
                        <Button
                            variant="outline"
                            size="compact"
                            data-testid="pane-session-switcher"
                            className="min-w-0 flex-1 justify-start"
                        >
                            {sessionLabel(current, false)}
                            <CaretDown aria-hidden className="ag-caret" />
                        </Button>
                    </PopoverTrigger>
                    <PopoverContent
                        align="start"
                        aria-label={t("builder.page.sessions")}
                        className="flex max-h-90 w-[var(--radix-popover-trigger-width)] min-w-popover-sm flex-col overflow-y-auto p-1"
                    >
                        {pick.sessions.map((row) => (
                            <button
                                key={row.session_id}
                                type="button"
                                aria-current={row.session_id === current.session_id || undefined}
                                onClick={() => {
                                    pick.pick(row.session_id)
                                    setOpen(false)
                                }}
                                className={cn(
                                    MENU_ITEM,
                                    "shrink-0 border-0 bg-transparent text-left text-foreground hover:bg-accent focus-visible:bg-accent",
                                    row.session_id === current.session_id && "bg-selected",
                                )}
                            >
                                {sessionLabel(row, true)}
                            </button>
                        ))}
                    </PopoverContent>
                </Popover>
            ) : null}
            <Button
                variant="outline"
                size="compact"
                data-testid="pane-new-session"
                aria-label={t("agentSidebar.newSession")}
                onClick={pick.startNew}
                className="ml-auto"
            >
                <Plus aria-hidden data-icon="inline-start" />
                <span className="max-sm:hidden">{t("agentSidebar.newSession")}</span>
                <span className="sm:hidden">{t("builder.page.newSessionShort")}</span>
            </Button>
        </div>
    )
}
