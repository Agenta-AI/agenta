import {useEffect} from "react"

import {builderAgentRevisionIdQueryAtom} from "@agenta/entities/workflow"
import {
    DriveSessionProvider,
    SessionFilesPane,
    sessionFilesPaneOpenAtomFamily,
} from "@agenta/entity-ui/drive"
import {useAtomValue, useSetAtom} from "jotai"

const SCOPE = "builder-page:files"

/** The Files tab: the files the builder made in this chat. */
export const FilesTabContent = ({builderSessionId}: {builderSessionId: string}) => {
    const revisionId = useAtomValue(builderAgentRevisionIdQueryAtom).data ?? null
    const setOpen = useSetAtom(sessionFilesPaneOpenAtomFamily(SCOPE))
    useEffect(() => setOpen(true), [setOpen])
    return (
        <DriveSessionProvider sessionId={builderSessionId} revisionId={revisionId}>
            <SessionFilesPane scope={SCOPE} sessionId={builderSessionId} closeControl="none" />
        </DriveSessionProvider>
    )
}
