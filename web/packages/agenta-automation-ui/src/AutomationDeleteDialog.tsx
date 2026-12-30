import {useRef} from "react"

import {useT} from "@agenta/i18n"
import automationsPanelCatalog from "@agenta/i18n/catalogs/automations.panel"
import automationsScreensCatalog from "@agenta/i18n/catalogs/automations.screens"
import {PaneConfirmDialog, usePaneToast} from "@agenta/ui/pane"

import type {Automation} from "./automationModel"
import {useAutomationRowActions} from "./list/useAutomationRowActions"

export interface AutomationDeleteDialogProps {
    /** Null: closed. */
    automation: Automation | null
    onClose: () => void
    onDeleted?: () => void
}

/** "Delete this automation?". A failed delete says so in the dialog, which stays open. */
export const AutomationDeleteDialog = ({
    automation,
    onClose,
    onDeleted,
}: AutomationDeleteDialogProps) => {
    const t = useT(automationsPanelCatalog, automationsScreensCatalog)
    const toast = usePaneToast()
    const {remove} = useAutomationRowActions()
    // The dialog fades out with its text.
    const shown = useRef(automation)
    if (automation) shown.current = automation
    const name = shown.current?.raw.name?.trim()
    return (
        <PaneConfirmDialog
            open={automation !== null}
            onOpenChange={(open) => (open ? undefined : onClose())}
            title={t("automations.screens.deleteTitle")}
            description={
                name
                    ? t("automations.screens.deleteMessage", {name})
                    : t("automations.panel.deleteUnnamed")
            }
            confirmLabel={t("automations.screens.delete")}
            tone="destructive"
            errorText={t("automations.panel.deleteFailed")}
            onConfirm={async () => {
                if (!automation) return
                await remove(automation)
                toast.show({kind: "success", text: t("automations.screens.deleted")})
                onDeleted?.()
            }}
        />
    )
}
