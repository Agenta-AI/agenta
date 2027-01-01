import {useAtom, useAtomValue} from "jotai"

import {FilesDrawer} from "./FilesDrawer"
import {driveQuickLookAtomFamily} from "./quickLook"
import {filesDrawerStagedAtomFamily, useSessionDriveRequest} from "./useSessionDriveRequest"

/** The Files drawer of a chat with no right pane: a file link or a staged drop opens it. */
export function SessionFilesDrawer({sessionId}: {sessionId: string}) {
    const [quickLook, setQuickLook] = useAtom(driveQuickLookAtomFamily(sessionId))
    const staged = useAtomValue(filesDrawerStagedAtomFamily(sessionId))
    const open = quickLook !== null || staged.length > 0
    const request = useSessionDriveRequest(sessionId, open)
    return (
        <FilesDrawer
            {...request}
            open={open}
            onClose={() => {
                setQuickLook(null)
                request.onStagedChange([])
            }}
        />
    )
}
