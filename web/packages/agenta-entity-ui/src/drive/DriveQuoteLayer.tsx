import {type RefObject, useContext} from "react"

import {QuoteSelectionLayer} from "@agenta/editor/quote-selection"

import {useDriveSessionId} from "./driveSessionContext"
import {DriveNoteBoxContext} from "./previewCommentMode"

/** Comments on a file's text: select a part, and write a note about it. */
export const DriveQuoteLayer = ({rootRef}: {rootRef: RefObject<HTMLElement | null>}) => (
    <QuoteSelectionLayer
        rootRef={rootRef}
        sessionId={useDriveSessionId()}
        NoteBox={useContext(DriveNoteBoxContext)}
    />
)
