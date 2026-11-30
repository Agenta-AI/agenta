import {useState, type ReactNode} from "react"

import {agentWorkflowsListQueryStateAtom} from "@agenta/entities/workflow"
import {AgentPickerPanel} from "@agenta/entity-ui/agent"
import {useT} from "@agenta/i18n"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import {Popover, PopoverContent, PopoverTrigger} from "@agenta/ui/ui"
import {useAtomValue, useStore} from "jotai"

import type {AgentRef} from "./paneAgent"

const NO_SELECTION: string[] = []

/**
 * The builder's agent picker: the app's one agent picker panel (CONS-02) behind the caller's
 * trigger. A pick names the agent; the caller opens its tab or puts its chip in the composer.
 */
export const AgentPicker = ({
    trigger,
    onPick,
    selectedId = null,
}: {
    trigger: ReactNode
    onPick: (agent: AgentRef) => void
    /** The agent already picked: its row wears the check. */
    selectedId?: string | null
}) => {
    const t = useT(builderPageCatalog)
    const store = useStore()
    const [open, setOpen] = useState(false)
    const pick = (agentId: string) => {
        const agent = store
            .get(agentWorkflowsListQueryStateAtom)
            .data?.find((a) => a.id === agentId)
        setOpen(false)
        onPick({id: agentId, name: agent?.name || agent?.slug || ""})
    }

    return (
        <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>{trigger}</PopoverTrigger>
            <PopoverContent
                align="start"
                sideOffset={6}
                aria-label={t("builder.page.pickAgent")}
                className="flex w-popover-md flex-col gap-0 p-0"
                data-testid="builder-agent-picker"
                // The panel takes the caret itself, a frame late (FORM-03).
                onOpenAutoFocus={(event) => event.preventDefault()}
            >
                <AgentPickerPanel
                    selectedIds={selectedId ? [selectedId] : NO_SELECTION}
                    onSelect={pick}
                />
            </PopoverContent>
        </Popover>
    )
}
