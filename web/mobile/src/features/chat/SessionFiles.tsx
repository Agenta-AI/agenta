import type {ComponentProps} from "react"

import {QuoteReplyBox} from "@agenta/chat/components"
import {DriveNoteBoxContext, SessionFilesPane} from "@agenta/entity-ui/drive"

/** The Files of a chat: a note on a file's text is written in the chat's own box. */
export const SessionFiles = (props: ComponentProps<typeof SessionFilesPane>) => (
    <DriveNoteBoxContext.Provider value={QuoteReplyBox}>
        <SessionFilesPane {...props} />
    </DriveNoteBoxContext.Provider>
)
