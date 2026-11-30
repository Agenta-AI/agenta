import {useState} from "react"

import {useT} from "@agenta/i18n"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import {sessionRowVm} from "@agenta/sessions/row"
import {SimpleTooltip} from "@agenta/ui/composed"
import {Button, MENU_ITEM, Popover, PopoverContent, PopoverTrigger, Spinner} from "@agenta/ui/ui"
import {CaretDown} from "@phosphor-icons/react"

import {cn} from "@/lib/utils"

import type {PaneSessionPick} from "./PaneSessions"

/**
 * The open session's name on the pane's path bar ("← Sessions / name ▾"): it opens the agent's
 * latest sessions to switch to one in place.
 */
export const PaneSessionSwitcher = ({pick}: {pick: PaneSessionPick}) => {
    const t = useT(builderPageCatalog)
    const [open, setOpen] = useState(false)
    const current = pick.session
    if (!current) return null
    const title = (session: typeof current) =>
        sessionRowVm(session, {pinned: false, pending: undefined}).title
    return (
        <Popover open={open} onOpenChange={setOpen}>
            <SimpleTooltip title={t("builder.page.switchSession")}>
                <PopoverTrigger asChild>
                    <Button
                        variant="ghost"
                        type="button"
                        data-testid="pane-session-switcher"
                        className="-mx-1.5 flex min-w-0 cursor-pointer items-center gap-1 rounded-control-sm border-0 bg-transparent px-1.5 py-1 text-label text-foreground hover:bg-accent h-auto justify-start font-normal"
                    >
                        <span className="truncate">{title(current)}</span>
                        <CaretDown
                            aria-hidden
                            size={12}
                            className="ag-caret shrink-0 text-muted-foreground"
                        />
                    </Button>
                </PopoverTrigger>
            </SimpleTooltip>
            <PopoverContent
                align="start"
                aria-label={t("builder.page.sessions")}
                className="flex max-h-90 w-72 flex-col overflow-y-auto p-1"
            >
                {pick.sessions.map((row) => {
                    const vm = sessionRowVm(row, {pinned: false, pending: undefined})
                    const selected = row.session_id === current.session_id
                    return (
                        <Button
                            variant="ghost"
                            key={row.session_id}
                            type="button"
                            aria-current={selected || undefined}
                            onClick={() => {
                                pick.pick(row.session_id)
                                setOpen(false)
                            }}
                            className={cn(
                                MENU_ITEM,
                                "shrink-0 border-0 bg-transparent text-left text-foreground hover:bg-accent focus-visible:bg-accent h-auto justify-start font-normal",
                                selected && "bg-selected",
                            )}
                        >
                            <span className="min-w-0 flex-1 truncate">{vm.title}</span>
                            {vm.status.status === "running" ? (
                                <Spinner className="size-3 shrink-0" />
                            ) : null}
                        </Button>
                    )
                })}
            </PopoverContent>
        </Popover>
    )
}
