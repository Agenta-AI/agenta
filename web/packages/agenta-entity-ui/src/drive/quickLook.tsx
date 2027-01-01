/** The file a chat asks its Files view to open: a drive path, or the tail of a tool path. */
import {atom} from "jotai"
import {atomFamily} from "jotai-family"

export const driveQuickLookAtomFamily = atomFamily((_sessionId: string) =>
    atom<{
        path: string
        /** Already the drive's presented path (a deep link), so no tail matching. */
        exact?: boolean
        /** Known to be a folder before its level loads. */
        folder?: boolean
    } | null>(null),
)
