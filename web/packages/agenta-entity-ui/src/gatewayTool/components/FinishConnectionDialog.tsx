import {useRef, useState} from "react"

import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import toolConnectionsCatalog from "@agenta/i18n/catalogs/entityUi.toolConnections"
import {LoadingButton} from "@agenta/ui/composed"
import {PaneDialog} from "@agenta/ui/pane"
import {Button} from "@agenta/ui/ui"
import {ArrowSquareOutIcon} from "@phosphor-icons/react"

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
    // The end of a sign-in never closes what opened after Cancel.
    const left = useRef(false)
    const close = () => {
        if (left.current) return
        left.current = true
        onClose()
    }
    const authorize = async () => {
        setAuthorizing(true)
        try {
            await onAuthorize()
            close()
        } catch {
            setAuthorizing(false)
        }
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
                            className="text-destructive hover:text-destructive"
                            disabled={authorizing}
                            onClick={() => {
                                close()
                                onDelete()
                            }}
                        >
                            {t("entityUi.toolConnections.delete")}
                        </Button>
                    ) : null}
                    <Button variant="ghost" onClick={close}>
                        {t("common.cancel")}
                    </Button>
                    {apiKey ? null : (
                        <LoadingButton loading={authorizing} onClick={() => void authorize()}>
                            <ArrowSquareOutIcon data-icon="inline-start" />
                            {t("entityUi.toolConnections.authorize")}
                        </LoadingButton>
                    )}
                </>
            }
        />
    )
}
