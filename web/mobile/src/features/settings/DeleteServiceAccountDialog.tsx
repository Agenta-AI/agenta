import {useState} from "react"

import type {ServiceAccount} from "@agenta/entities/serviceAccount"
import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import settingsServiceAccountsCatalog from "@agenta/i18n/catalogs/settings.serviceAccounts"
import {serverErrorMessage} from "@agenta/shared/utils"
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
    Button,
} from "@agenta/ui/ui"

/** "Delete service account": says how many keys stop working, then deletes it with its keys. */
export const DeleteServiceAccountDialog = ({
    account,
    onClose,
    onDelete,
}: {
    account: ServiceAccount | null
    onClose: () => void
    /** Throws when the API refuses; the dialog stays open and says why. */
    onDelete: (account: ServiceAccount) => Promise<void>
}) => {
    const t = useT(commonCatalog, settingsServiceAccountsCatalog)
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const count = account?.key_count ?? 0

    const close = () => {
        setError(null)
        onClose()
    }

    return (
        <AlertDialog
            open={Boolean(account)}
            onOpenChange={(next) => (next || busy ? undefined : close())}
        >
            <AlertDialogContent>
                <AlertDialogHeader>
                    <AlertDialogTitle>
                        {t("settings.serviceAccounts.deleteAccount")}
                    </AlertDialogTitle>
                    <AlertDialogDescription>
                        {t("common.thisCannotBeUndone")}
                    </AlertDialogDescription>
                </AlertDialogHeader>
                <p className="m-0 text-body">
                    {count > 0
                        ? t("settings.serviceAccounts.deleteBody", {
                              name: account?.name ?? "",
                              count,
                          })
                        : t("settings.serviceAccounts.deleteBodyNoKeys", {
                              name: account?.name ?? "",
                          })}
                </p>
                {error ? <p className="m-0 text-body text-destructive">{error}</p> : null}
                <AlertDialogFooter>
                    <AlertDialogCancel asChild>
                        <Button variant="outline" onClick={close} disabled={busy}>
                            {t("common.cancel")}
                        </Button>
                    </AlertDialogCancel>
                    <AlertDialogAction asChild>
                        <Button
                            variant="destructive"
                            disabled={busy}
                            onClick={async (event) => {
                                event.preventDefault()
                                if (!account) return
                                setBusy(true)
                                setError(null)
                                try {
                                    await onDelete(account)
                                } catch (cause) {
                                    setError(
                                        serverErrorMessage(cause) ?? t("common.thatDidNotWork"),
                                    )
                                } finally {
                                    setBusy(false)
                                }
                            }}
                        >
                            {busy ? t("common.working") : t("common.delete")}
                        </Button>
                    </AlertDialogAction>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    )
}
