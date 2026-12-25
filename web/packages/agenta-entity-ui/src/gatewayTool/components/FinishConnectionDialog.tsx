import {useState} from "react"

import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import toolConnectionsCatalog from "@agenta/i18n/catalogs/entityUi.toolConnections"
import {LoadingButton} from "@agenta/ui/composed"
import {PaneDialog} from "@agenta/ui/pane"
import {Button} from "@agenta/ui/ui"

/** A pending connection was never completed; this finishes its sign-in or deletes it. */
export const FinishConnectionDialog = ({
    name,
    apiKey,
    onAuthorize,
    onDelete,
    onClose,
}: {
    /** The app's display name. */
    name: string
    /** An API-key connection: no sign-in to reopen, so it can only be deleted and reconnected. */
    apiKey: boolean
    /** Starts the provider's sign-in and tells its own failure; ends once the window is open, or gone. */
    onAuthorize: () => Promise<void>
    /** Absent for someone who may not delete the connection. */
    onDelete?: () => void
    onClose: () => void
}) => {
    const t = useT(toolConnectionsCatalog, commonCatalog)
    const [authorizing, setAuthorizing] = useState(false)
    const authorize = async () => {
        setAuthorizing(true)
        try {
            await onAuthorize()
            onClose()
        } catch {
            setAuthorizing(false)
        }
    }
    const close = () => {
        if (!authorizing) onClose()
    }
    return (
        <PaneDialog
            open
            onClose={close}
            title={t("entityUi.toolConnections.finishConnecting", {name})}
            description={t(
                apiKey
                    ? "entityUi.toolConnections.apiKeyNeverVerified"
                    : "entityUi.toolConnections.signInNeverCompleted",
            )}
            footer={
                <>
                    {onDelete ? (
                        <Button
                            variant="ghost"
                            className="mr-auto text-destructive hover:text-destructive"
                            disabled={authorizing}
                            onClick={() => {
                                onClose()
                                onDelete()
                            }}
                        >
                            {t("entityUi.toolConnections.delete")}
                        </Button>
                    ) : null}
                    <Button variant="ghost" disabled={authorizing} onClick={close}>
                        {t("common.cancel")}
                    </Button>
                    {apiKey ? null : (
                        <LoadingButton loading={authorizing} onClick={() => void authorize()}>
                            {t("entityUi.toolConnections.authorize")}
                        </LoadingButton>
                    )}
                </>
            }
        />
    )
}
