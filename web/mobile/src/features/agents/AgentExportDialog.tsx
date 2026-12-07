import type {ReactNode} from "react"

import {useT} from "@agenta/i18n"
import agentsExport from "@agenta/i18n/catalogs/agents.export"
import {Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle} from "@agenta/ui/ui"

/** The Export agent dialog: its title for the agent, the close, and whatever state it shows. */
export const AgentExportDialog = ({
    name,
    onClose,
    children,
}: {
    name: string
    onClose: () => void
    children: ReactNode
}) => {
    const t = useT(agentsExport)
    return (
        <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
            <DialogContent
                data-testid="agent-export-modal"
                // Focus the dialog, not the Name field: a keystroke must not replace the selected name.
                onOpenAutoFocus={(event) => {
                    event.preventDefault()
                    ;(event.currentTarget as HTMLElement | null)?.focus()
                }}
                className="max-h-[calc(100dvh-32px)] max-w-content-sm gap-0 overflow-hidden p-0"
            >
                <DialogHeader className="gap-1 px-4 pb-3 pt-4 pr-12">
                    <DialogTitle>{t("agents.export.title", {name})}</DialogTitle>
                    <DialogDescription>{t("agents.export.subtitle")}</DialogDescription>
                </DialogHeader>
                {children}
            </DialogContent>
        </Dialog>
    )
}
