import {createT} from "@agenta/i18n"
import sessionsRowsCatalog from "@agenta/i18n/catalogs/sessions.rows"
import {PaneConfirmDialog, PaneLayoutProvider} from "@agenta/ui/pane"
import {useIsPhone} from "@agenta/ui/phone"
import {atom, useAtom} from "jotai"

const t = createT(sessionsRowsCatalog)

/** A session whose delete waits for the answer. */
export const sessionDeleteRequestAtom = atom<{
    title: string
    body: string
    /** Runs while the dialog waits, with Cancel off; it shows its own failure. */
    onDelete: () => Promise<void>
} | null>(null)

/** The one delete question of the app, for every list, menu and title. Mounted once, beside the providers. */
export const SessionDeleteHost = () => {
    const phone = useIsPhone()
    const [request, setRequest] = useAtom(sessionDeleteRequestAtom)
    if (!request) return null
    return (
        // Outside every pane: the window decides between a dialog and a sheet.
        <PaneLayoutProvider layout={{kind: phone ? "phone" : "page"}}>
            <PaneConfirmDialog
                open
                onOpenChange={() => setRequest(null)}
                title={request.title}
                description={request.body}
                confirmLabel={t("sessions.rows.delete")}
                tone="destructive"
                onConfirm={request.onDelete}
            />
        </PaneLayoutProvider>
    )
}
