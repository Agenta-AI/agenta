import {useEffect} from "react"

import {builderAgentRevisionIdQueryAtom} from "@agenta/entities/workflow"
import {DriveSessionProvider, sessionFilesPaneOpenAtomFamily} from "@agenta/entity-ui/drive"
import {useAtomValue, useSetAtom} from "jotai"

import {SessionFiles} from "../chat/SessionFiles"

const SCOPE = "builder-page:files"

/** The Files tab: the files the builder made in this chat. */
export const FilesTabContent = ({builderSessionId}: {builderSessionId: string}) => {
    const revisionId = useAtomValue(builderAgentRevisionIdQueryAtom).data ?? null
    const setOpen = useSetAtom(sessionFilesPaneOpenAtomFamily(SCOPE))
    useEffect(() => setOpen(true), [setOpen])
    return (
        <DriveSessionProvider sessionId={builderSessionId} revisionId={revisionId}>
            <SessionFiles scope={SCOPE} sessionId={builderSessionId} />
        </DriveSessionProvider>
    )
}
