import {useT} from "@agenta/i18n"
import queueDeleteCatalog from "@agenta/i18n/catalogs/annotation.queueDelete"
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

import type {useQueueDelete} from "./useQueueDelete"

/** The confirm dialog that a `useQueueDelete()` state opens. */
export const QueueDeleteDialog = ({remove}: {remove: ReturnType<typeof useQueueDelete>}) => {
    const t = useT(commonCatalog, queueDeleteCatalog)
    return (
        <AlertDialog
            open={remove.target !== null}
            onOpenChange={(next) => {
                if (!next && !remove.isDeleting) remove.cancel()
            }}
        >
            <AlertDialogContent>
                <AlertDialogHeader>
                    <AlertDialogTitle>{t("annotation.queueDelete.confirmTitle")}</AlertDialogTitle>
                    <AlertDialogDescription>
                        {t("annotation.queueDelete.cannotBeUndone")}
                    </AlertDialogDescription>
                </AlertDialogHeader>
                <div className="flex flex-col gap-1 text-body">
                    <span className="text-meta text-muted-foreground">
                        {t("annotation.queueDelete.queueLabel")}
                    </span>
                    <span className="font-medium">
                        {remove.target?.name || t("annotation.queueDelete.untitledQueue")}
                    </span>
                </div>
                {remove.error ? (
                    <p className="m-0 text-body text-destructive">{remove.error}</p>
                ) : null}
                <AlertDialogFooter>
                    <AlertDialogCancel asChild>
                        <Button
                            variant="outline"
                            onClick={remove.cancel}
                            disabled={remove.isDeleting}
                        >
                            {t("common.cancel")}
                        </Button>
                    </AlertDialogCancel>
                    <AlertDialogAction asChild>
                        <Button
                            variant="destructive"
                            disabled={remove.isDeleting}
                            onClick={(event) => {
                                event.preventDefault()
                                void remove.confirm()
                            }}
                        >
                            {remove.isDeleting ? t("common.working") : t("common.delete")}
                        </Button>
                    </AlertDialogAction>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    )
}
