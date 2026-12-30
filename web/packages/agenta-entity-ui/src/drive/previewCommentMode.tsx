// Comment mode for the open file: the header toggles it, the bodies read it.
import {
    createContext,
    useContext,
    useEffect,
    useMemo,
    useState,
    type ComponentType,
    type ReactNode,
} from "react"

import type {PreviewCommentTarget, QuoteNoteBoxProps} from "@agenta/editor/quote-selection"

import {useDriveSessionId} from "./driveSessionContext"

interface PreviewCommentMode {
    enabled: boolean
    setEnabled: (enabled: boolean) => void
    /** Only the Files pane comments; the same bodies in the chat media viewer do not. */
    inPane: boolean
}

const PreviewCommentModeContext = createContext<PreviewCommentMode>({
    enabled: false,
    setEnabled: () => {},
    inPane: false,
})

/** The box a note on a file's text is written in; the chat gives its own. Default: a plain field. */
export const DriveNoteBoxContext = createContext<ComponentType<QuoteNoteBoxProps> | undefined>(
    undefined,
)

/** One per Files pane; a new `fileKey` turns the mode off. */
export function PreviewCommentModeProvider({
    fileKey,
    children,
}: {
    fileKey: string | null
    children: ReactNode
}) {
    const [enabled, setEnabled] = useState(false)
    useEffect(() => setEnabled(false), [fileKey])
    const value = useMemo(() => ({enabled, setEnabled, inPane: true}), [enabled])
    return (
        <PreviewCommentModeContext.Provider value={value}>
            {children}
        </PreviewCommentModeContext.Provider>
    )
}

export const usePreviewCommentMode = (): PreviewCommentMode => useContext(PreviewCommentModeContext)

/** The conversation comments go to; null outside the Files pane or a conversation. */
export const usePreviewCommentSession = (): string | null => {
    const sessionId = useDriveSessionId()
    return useContext(PreviewCommentModeContext).inPane ? sessionId : null
}

/** Who a preview comment belongs to: the file, as the agent and the pins see it. */
export const previewTarget = (
    path: string,
    displayPath?: string,
    mountId?: string,
): PreviewCommentTarget => ({
    path,
    displayPath: displayPath ?? path,
    fileName: path.split("/").pop() ?? path,
    mountId,
})
