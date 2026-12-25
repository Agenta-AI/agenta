import {sessionRowVm} from "@agenta/sessions/row"
import {DropdownMenuRadioGroup, DropdownMenuRadioItem, Spinner} from "@agenta/ui/ui"

import type {PaneSessionPick} from "./PaneSessions"

/** The rows of the menu on the open session's name: the agent's latest sessions, to switch in place. */
export const PaneSessionMenuRows = ({pick}: {pick: PaneSessionPick}) => (
    <DropdownMenuRadioGroup value={pick.session?.session_id} onValueChange={pick.pick}>
        {pick.sessions.map((row) => {
            const vm = sessionRowVm(row, {pinned: false, pending: undefined})
            return (
                <DropdownMenuRadioItem key={row.session_id} value={row.session_id}>
                    <span className="flex min-w-0 items-center gap-2">
                        <span className="min-w-0 flex-1 truncate">{vm.title}</span>
                        {vm.status.status === "running" ? (
                            <Spinner className="size-3 shrink-0" />
                        ) : null}
                    </span>
                </DropdownMenuRadioItem>
            )
        })}
    </DropdownMenuRadioGroup>
)
