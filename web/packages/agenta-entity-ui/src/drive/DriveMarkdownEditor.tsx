/** An editable markdown file: the Instructions editor, with its toolbar under the header. */
import {useCallback, useRef, useState} from "react"

import {useDriveFileDraft} from "@agenta/entities/drive"

import {MarkdownEditor} from "../DrillInView/SchemaControls/MarkdownEditor"

import {DriveQuoteLayer} from "./DriveQuoteLayer"
import type {DriveOpenFile} from "./openFile"
import {usePreviewCommentMode} from "./previewCommentMode"
import {LinesSkeleton} from "./previews/PreviewSkeleton"
import {useQuotableFile} from "./quotable"
import {useDriveLinkClick} from "./useDriveLinkClick"
import {useDriveSaveKey} from "./useDriveSaveKey"

export function DriveMarkdownEditor({
    file,
    onSave,
    onNavigate,
    linkExists,
}: {
    file: DriveOpenFile
    onSave: () => void
    onNavigate: (path: string) => void
    linkExists?: (path: string) => boolean
}) {
    const {value, onChange: onDraftChange} = useDriveFileDraft(file.mount, file.path)
    // The rich view rewrites the text on load: only what follows the person's input is an edit.
    const userInput = useRef(false)
    const markInput = useCallback(() => {
        userInput.current = true
    }, [])
    const onChange = useCallback(
        (text: string) => {
            onDraftChange(text, userInput.current)
            userInput.current = false
        },
        [onDraftChange],
    )
    const onKeyDown = useDriveSaveKey(onSave)
    // A link to a neighbouring file opens it here; a web URL stays Lexical's (a new tab).
    const onLinkClick = useDriveLinkClick(file.displayPath, onNavigate, linkExists)
    // Lexical paints its default view first; the skeleton stays until the rendered one.
    const [ready, setReady] = useState(false)
    const onViewApplied = useCallback(() => setReady(true), [])
    const [toolbar, setToolbar] = useState<HTMLDivElement | null>(null)
    const {enabled: commenting} = usePreviewCommentMode()
    // The quote reads the draft, so its line range matches what is on screen.
    const rootRef = useRef<HTMLDivElement>(null)
    const quotable = useQuotableFile(file.mount, file.path, file.displayPath, value ?? undefined)
    if (value === null) return <LinesSkeleton toolbar />
    return (
        <>
            {ready ? null : <LinesSkeleton toolbar />}
            <div
                className={ready ? "flex min-h-0 flex-1 flex-col" : "hidden"}
                onKeyDown={onKeyDown}
                onBeforeInputCapture={markInput}
                onKeyDownCapture={markInput}
                onPasteCapture={markInput}
                onCutCapture={markInput}
                onDropCapture={markInput}
                // The toolbar is a portal of the editor, and still bubbles here.
                onPointerDownCapture={markInput}
            >
                {/* It dims in comment mode and keeps its row, so the text does not move. */}
                <div
                    ref={setToolbar}
                    inert={commenting}
                    className={`box-border flex h-10 shrink-0 items-center border-0 border-b border-solid border-border-muted px-1.5 transition-opacity duration-fast ${
                        commenting ? "opacity-50" : ""
                    }`}
                />
                <div
                    ref={rootRef}
                    tabIndex={-1}
                    className="md-prose-panel md-prose-field relative flex min-h-0 flex-1 flex-col outline-none [&_.editor-heading-h1]:!text-title in-data-[phone-scale]:[&_.editor-heading-h1]:!text-heading"
                    {...quotable}
                >
                    <DriveQuoteLayer rootRef={rootRef} />
                    <MarkdownEditor
                        aria-label={file.displayPath}
                        value={value}
                        onChange={onChange}
                        view="rendered"
                        onViewApplied={onViewApplied}
                        immediate
                        toolbarContainer={toolbar}
                        toolbarEveryTool
                        grow
                        onLinkClick={onLinkClick}
                    />
                </div>
            </div>
        </>
    )
}
