import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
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

import type {ConfirmDialogState} from "./useConfirmModal"

/** The dialog that a `useConfirmModal()` state opens. */
export const ConfirmModalDialog = ({dialog}: {dialog: ConfirmDialogState}) => {
    const t = useT(commonCatalog)
    return (
        <AlertDialog
            open={Boolean(dialog.request)}
            onOpenChange={(next) => {
                if (!next && !dialog.pending) dialog.close()
            }}
        >
            <AlertDialogContent>
                <AlertDialogHeader>
                    <AlertDialogTitle>{dialog.request?.title ?? ""}</AlertDialogTitle>
                    <AlertDialogDescription>{dialog.request?.message ?? ""}</AlertDialogDescription>
                </AlertDialogHeader>
                {dialog.error ? (
                    <p className="m-0 text-body text-destructive">{dialog.error}</p>
                ) : null}
                <AlertDialogFooter>
                    <AlertDialogCancel asChild>
                        <Button variant="outline" onClick={dialog.close} disabled={dialog.pending}>
                            {dialog.request?.cancelText ?? t("common.cancel")}
                        </Button>
                    </AlertDialogCancel>
                    <AlertDialogAction asChild>
                        <Button
                            variant={dialog.request?.danger === false ? "default" : "destructive"}
                            disabled={dialog.pending}
                            onClick={(event) => {
                                event.preventDefault()
                                void dialog.runConfirm()
                            }}
                        >
                            {dialog.pending
                                ? t("common.working")
                                : (dialog.request?.okText ?? t("common.confirm"))}
                        </Button>
                    </AlertDialogAction>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    )
}
