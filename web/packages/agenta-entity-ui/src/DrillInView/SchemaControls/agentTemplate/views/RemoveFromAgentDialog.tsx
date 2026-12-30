import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import integrationViewsCatalog from "@agenta/i18n/catalogs/entityUi.integrationViews"
import {PaneConfirmDialog} from "@agenta/ui/pane"

export interface RemoveFromAgentDialogProps {
    open: boolean
    /** The item's name, as its row shows it. */
    name: string
    /** What stays after the remove ("The connection stays in the project."). */
    body: string
    /** Resolve false, or reject, to keep the dialog open with an error. */
    onConfirm: () => boolean | void | Promise<boolean | void>
    /** Closed, also after a remove that worked. */
    onCancel: () => void
}

/** The one question before an item leaves the agent. */
export function RemoveFromAgentDialog({
    open,
    name,
    body,
    onConfirm,
    onCancel,
}: RemoveFromAgentDialogProps) {
    const t = useT(integrationViewsCatalog, commonCatalog)
    return (
        <PaneConfirmDialog
            open={open}
            onOpenChange={(next) => {
                if (!next) onCancel()
            }}
            title={t("entityUi.integrationViews.removeTitle", {name})}
            description={body}
            confirmLabel={t("common.remove")}
            tone="destructive"
            onConfirm={onConfirm}
        />
    )
}
