import {useState} from "react"

import {deleteSessionRemote} from "@agenta/entities/session"
import {useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import {sidebarToastAtom} from "@agenta/navigation-ui/sidebar"
import {useSessionActions} from "@agenta/sessions-ui"
import {LoadingButton} from "@agenta/ui/composed"
import {
    AlertDialog,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
    Button,
} from "@agenta/ui/ui"
import {CircleNotchIcon} from "@phosphor-icons/react"
import {useAtom, useSetAtom} from "jotai"

import {useLeaveSession} from "../chat/useLeaveSession"

import {deleteSessionRequestAtom} from "./deleteSession"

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
    /** The width of the button that was pressed, while the server works: its word changes. */
    const [busyWidth, setBusyWidth] = useState<number | null>(null)
    const deleting = busyWidth !== null
    const setToast = useSetAtom(sidebarToastAtom)
    const {settleRemoved} = useSessionActions({onRemoved: useLeaveSession(projectURL)})
    if (!request) return null

    const {session, title} = request
    const remove = async (width: number) => {
        setBusyWidth(width)
        const done = await deleteSessionRemote({sessionId: session.sessionId, projectId}).catch(
            () => null,
        )
        setBusyWidth(null)
        setRequest(null)
        if (!done) {
            setToast({
                kind: "failed",
                text: t("sidebar.failed.delete"),
                onRetry: () => setRequest(request),
            })
            return
        }
        await settleRemoved({sessionId: session.sessionId, appId: session.agentId})
    }
    return (
        <AlertDialog
            open
            onOpenChange={(open) => (open || deleting ? undefined : setRequest(null))}
        >
            <AlertDialogContent className="ag-sb-delete">
                <AlertDialogHeader className="gap-2">
                    <AlertDialogTitle>{t("sidebar.delete.title")}</AlertDialogTitle>
                    <AlertDialogDescription className="text-body-sm">
                        {t("sidebar.delete.body", {name: title})}
                    </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter className="ag-sb-dialog-buttons mx-0 mb-0 border-0 bg-transparent p-0">
                    <AlertDialogCancel asChild>
                        <Button variant="outline" size="compact" disabled={deleting}>
                            {t("sidebar.delete.cancel")}
                        </Button>
                    </AlertDialogCancel>
                    <LoadingButton
                        variant="destructive"
                        size="compact"
                        loading={deleting}
                        onClick={(event) => void remove(event.currentTarget.offsetWidth)}
                        style={{minWidth: busyWidth ?? undefined}}
                        className={deleting ? "opacity-50" : undefined}
                    >
                        {deleting ? <CircleNotchIcon className="size-3!" /> : null}
                        {deleting ? t("sidebar.delete.deleting") : t("sidebar.delete.confirm")}
                    </LoadingButton>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    )
}
