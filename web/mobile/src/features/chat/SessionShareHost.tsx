import {useAtom} from "jotai"
import dynamic from "next/dynamic"

import {shareDialogRequestAtom} from "./shareDialogState"

// Loaded on first open: the dialog and its people search stay out of the app shell.
const SessionShareDialogBound = dynamic(
    () => import("./SessionShareDialogBound").then((module) => module.SessionShareDialogBound),
    {ssr: false},
)

/**
 * The one Share dialog of the app, for whichever session `shareDialogRequestAtom` names. Mounted
 * once beside the app's providers, so the tab strip and every row menu open the same dialog.
 */
export const SessionShareHost = () => {
    const [request, setRequest] = useAtom(shareDialogRequestAtom)
    if (!request) return null
    return (
        <SessionShareDialogBound
            key={request.sessionId}
            request={request}
            onClose={() => setRequest(null)}
        />
    )
}
