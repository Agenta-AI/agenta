import {type RefObject, useContext} from "react"

import {QuoteSelectionLayer} from "@agenta/editor/quote-selection"

import {useDriveSessionId} from "./driveSessionContext"
import {DriveNoteBoxContext, usePreviewCommentMode} from "./previewCommentMode"

/** Comments on a file's text: select a part, and write a note about it. */
export const DriveQuoteLayer = ({rootRef}: {rootRef: RefObject<HTMLElement | null>}) => (
    <QuoteSelectionLayer
        rootRef={rootRef}
        sessionId={useDriveSessionId()}
        replyOnSelect={usePreviewCommentMode().enabled}
        NoteBox={useContext(DriveNoteBoxContext)}
    />
)
