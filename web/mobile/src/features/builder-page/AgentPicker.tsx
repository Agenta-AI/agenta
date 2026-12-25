import {useState, type ReactElement} from "react"

import {PaneSearchMenu} from "@agenta/ui/pane"

import type {AgentRef} from "./paneAgent"
import {useAgentSearch} from "./useAgentSearch"

/** The agent search behind a button; the caller opens the agent's tab or puts its chip in the composer. */
export const AgentPicker = ({
    trigger,
    onPick,
    selectedId = null,
}: {
    trigger: ReactElement
    onPick: (agent: AgentRef) => void
    /** The agent already picked: its row wears the check. */
    selectedId?: string | null
}) => {
    const [open, setOpen] = useState(false)
    const search = useAgentSearch(onPick, selectedId)
    return <PaneSearchMenu {...search} open={open} onOpenChange={setOpen} trigger={trigger} />
}
