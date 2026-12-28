import {useT} from "@agenta/i18n"
import sessionsRowsCatalog from "@agenta/i18n/catalogs/sessions.rows"
import {PaneConfirmDialog, PaneLayoutProvider} from "@agenta/ui/pane"
import {useIsPhone} from "@agenta/ui/phone"

import type {SessionDeleteRequest} from "./SessionDeleteHost"

export const SessionDeleteDialog = ({
    request,
    onClose,
}: {
    request: SessionDeleteRequest
    onClose: () => void
}) => {
    const t = useT(sessionsRowsCatalog)
    const phone = useIsPhone()
    return (
        // Outside every pane: the window decides between a dialog and a sheet.
        <PaneLayoutProvider layout={{kind: phone ? "phone" : "page"}}>
            <PaneConfirmDialog
                open
                onOpenChange={onClose}
                title={request.title}
                description={request.body}
                confirmLabel={t("sessions.rows.delete")}
                tone="destructive"
                onConfirm={request.onDelete}
            />
        </PaneLayoutProvider>
    )
}
