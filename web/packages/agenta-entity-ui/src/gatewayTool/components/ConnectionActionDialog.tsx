import {useState} from "react"

import {useT, type CatalogKey} from "@agenta/i18n"
import integrationDrawerCatalog from "@agenta/i18n/catalogs/entityUi.integrationDrawer"
import {serverErrorMessage} from "@agenta/shared/utils"
import {PaneConfirmDialog} from "@agenta/ui/pane"

export type ConnectionAction = "revoke" | "delete"

type Copy = Record<
    "title" | "body" | "confirm" | "failed",
    CatalogKey<typeof integrationDrawerCatalog>
>

const COPY: Record<ConnectionAction, Copy> = {
    revoke: {
        title: "entityUi.integrationDrawer.revokeTitle",
        body: "entityUi.integrationDrawer.revokeBody",
        confirm: "entityUi.integrationDrawer.revoke",
        failed: "entityUi.integrationDrawer.revokeFailed",
    },
    delete: {
        title: "entityUi.integrationDrawer.deleteTitle",
        body: "entityUi.integrationDrawer.deleteBody",
        confirm: "entityUi.integrationDrawer.delete",
        failed: "entityUi.integrationDrawer.deleteFailed",
    },
}

/** Asks before a connection is revoked or deleted. It stays open with the reason when that fails. */
export function ConnectionActionDialog({
    action,
    name,
    onConfirm,
    onClose,
}: {
    action: ConnectionAction
    name: string
    onConfirm: () => Promise<void>
    onClose: () => void
}) {
    const t = useT(integrationDrawerCatalog)
    const [problem, setProblem] = useState<string | null>(null)
    const copy = COPY[action]
    return (
        <PaneConfirmDialog
            open
            onOpenChange={(open) => (open ? undefined : onClose())}
            title={t(copy.title, {name})}
            description={t(copy.body)}
            confirmLabel={t(copy.confirm)}
            tone="destructive"
            onConfirm={async () => {
                try {
                    await onConfirm()
                    return true
                } catch (cause) {
                    setProblem(serverErrorMessage(cause))
                    return false
                }
            }}
            errorText={problem ?? t(copy.failed)}
        />
    )
}
