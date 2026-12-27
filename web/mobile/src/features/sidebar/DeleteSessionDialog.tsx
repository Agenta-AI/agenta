import {useState} from "react"

import {deleteSessionRemote} from "@agenta/entities/session"
import {useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import {sidebarToastAtom} from "@agenta/navigation-ui/sidebar"
import {unpinSessionAtom} from "@agenta/sessions/state"
import {LoadingButton} from "@agenta/ui/composed"
import {
    AlertDialog,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "@agenta/ui/ui"
import {useAtom, useSetAtom} from "jotai"

import {deleteSessionRequestAtom} from "./deleteSession"
import {useSessionRemoved} from "./useSessionRemoved"

/** Asks before a session is deleted. It stands outside the sidebar, which closes first on a phone. */
export const DeleteSessionDialog = ({
    projectId,
    projectURL,
}: {
    projectId: string
    projectURL: string
}) => {
    const t = useT(sidebarCatalog)
    const [request, setRequest] = useAtom(deleteSessionRequestAtom)
    const [deleting, setDeleting] = useState(false)
    const setToast = useSetAtom(sidebarToastAtom)
    const unpin = useSetAtom(unpinSessionAtom)
    const {leave, refresh} = useSessionRemoved(projectURL)
    if (!request) return null

    const {session, title} = request
    const remove = async () => {
        setDeleting(true)
        const done = await deleteSessionRemote({sessionId: session.sessionId, projectId}).catch(
            () => null,
        )
        setDeleting(false)
        setRequest(null)
        if (!done) {
            setToast({
                kind: "failed",
                text: t("sidebar.failed.delete"),
                onRetry: () => setRequest(request),
            })
            return
        }
        unpin(session.sessionId)
        await leave(session)
        refresh()
    }
    return (
        <AlertDialog
            open
            onOpenChange={(open) => (open || deleting ? undefined : setRequest(null))}
        >
            <AlertDialogContent className="ag-sb-delete">
                <AlertDialogHeader>
                    <AlertDialogTitle>{t("sidebar.delete.title")}</AlertDialogTitle>
                    <AlertDialogDescription>
                        {t("sidebar.delete.body", {name: title})}
                    </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                    <AlertDialogCancel disabled={deleting}>
                        {t("sidebar.delete.cancel")}
                    </AlertDialogCancel>
                    <LoadingButton
                        variant="destructive"
                        loading={deleting}
                        onClick={() => void remove()}
                    >
                        {t("sidebar.delete.confirm")}
                    </LoadingButton>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    )
}
