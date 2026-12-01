import type {ReactNode} from "react"

import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import settingsApiKeysTabCatalog from "@agenta/i18n/catalogs/settings.apiKeysTab"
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

/** "Revoke API key": asks before a key stops working; `body` names the key. */
export const RevokeKeyDialog = ({
    body,
    busy,
    onAnswer,
}: {
    /** Null keeps the dialog closed. */
    body: ReactNode | null
    busy: boolean
    onAnswer: (ok: boolean) => void
}) => {
    const t = useT(commonCatalog, settingsApiKeysTabCatalog)
    return (
        <AlertDialog
            open={body !== null}
            onOpenChange={(next) => {
                if (!next && !busy) onAnswer(false)
            }}
        >
            <AlertDialogContent>
                <AlertDialogHeader>
                    <AlertDialogTitle>{t("settings.apiKeysTab.revokeTitle")}</AlertDialogTitle>
                    <AlertDialogDescription>
                        {t("common.thisCannotBeUndone")}
                    </AlertDialogDescription>
                </AlertDialogHeader>
                <div className="text-body">{body}</div>
                <AlertDialogFooter>
                    <AlertDialogCancel asChild>
                        <Button variant="outline" onClick={() => onAnswer(false)} disabled={busy}>
                            {t("common.cancel")}
                        </Button>
                    </AlertDialogCancel>
                    <AlertDialogAction asChild>
                        <Button
                            variant="destructive"
                            disabled={busy}
                            onClick={(event) => {
                                event.preventDefault()
                                onAnswer(true)
                            }}
                        >
                            {busy ? t("common.working") : t("common.revoke")}
                        </Button>
                    </AlertDialogAction>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    )
}
