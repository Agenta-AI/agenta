/** An editable code or plain text file: the kit's code editor over the draft. */
import {useMemo, useRef} from "react"

import {type CodeLanguage, EditorProvider} from "@agenta/editor/editor"
import {SharedEditor} from "@agenta/editor/shared-editor"
import {driveCodeLanguage, useDriveFileDraft} from "@agenta/entities/drive"

import {DriveQuoteLayer} from "./DriveQuoteLayer"
import type {DriveOpenFile} from "./openFile"
import {LinesSkeleton} from "./previews/PreviewSkeleton"
import {useQuotableFile} from "./quotable"
import {useDriveSaveKey} from "./useDriveSaveKey"

/** The kit editor's grammar for a file; generic for languages it doesn't tokenize. */
const editorLanguage = (path: string): CodeLanguage => {
    switch (driveCodeLanguage(path)) {
        case "json":
            return "json"
        case "yaml":
            return "yaml"
        case "python":
            return "python"
        case "javascript":
        case "jsx":
            return "javascript"
        case "typescript":
        case "tsx":
            return "typescript"
        default:
            return "code"
    }
}

// Every kit wrapper takes the column's height; the <code> element is the scroller.
const FILL = [
    "[&_.agenta-rich-text-editor]:h-full [&_.agenta-shared-editor]:h-full [&_.agenta-shared-editor]:!min-h-0 [&_.agenta-shared-editor]:!border-0 [&_.agenta-shared-editor]:!rounded-none [&_.agenta-shared-editor]:!p-0",
    "[&_.agenta-editor-wrapper]:h-full [&_.editor-container]:h-full [&_.editor-container]:!overflow-visible",
    "[&_.editor-inner]:h-full [&_.editor-input]:h-full [&_.editor-code]:h-full [&_.editor-code]:!overflow-auto",
    "[&_.editor-container]:!bg-transparent [&_.editor-inner]:!border-0 [&_.editor-inner]:!bg-transparent",
].join(" ")

// 12px above, 16px at the side; the numbers have no line of their own.
const TEXT = [
    "[&_.editor-code]:!m-0 [&_.editor-code]:box-border [&_.editor-code]:!bg-transparent [&_.editor-code]:!px-4 [&_.editor-code]:!py-3 [&_.editor-code]:!font-mono [&_.editor-code]:!text-code [&_.editor-code]:!leading-5",
    "[&_.editor-code-line]:!indent-0 [&_.editor-code-line::before]:!border-0 [&_.editor-code-line::before]:!bg-transparent [&_.editor-code-line::before]:!pr-0",
].join(" ")

/** The column of numbers: 24px, wider from line 1,000. */
const NUMBERS = {
    short: "[&_.editor-code-line]:!pl-9 [&_.editor-code-line::before]:!w-6",
    long: "[&_.editor-code-line]:!pl-13 [&_.editor-code-line::before]:!w-10",
}

export function DriveCodeEditor({file, onSave}: {file: DriveOpenFile; onSave: () => void}) {
    // Mounted on the given text: `initialValue` per keystroke would re-read the whole document.
    const {given, value, onChange} = useDriveFileDraft(file.mount, file.path)
    const onKeyDown = useDriveSaveKey(onSave)
    // The quote reads the live draft, so its line range matches what is on screen.
    const rootRef = useRef<HTMLDivElement>(null)
    const quotable = useQuotableFile(file.mount, file.path, file.displayPath, value ?? undefined)
    const long = useMemo(() => (given?.text.split("\n").length ?? 0) > 999, [given])
    if (given === null) return <LinesSkeleton />
    const language = editorLanguage(file.path)
    const editorId = `drive-code-${file.mount?.id ?? ""}-${file.path}`
    return (
        <div
            ref={rootRef}
            tabIndex={-1}
            className={`relative flex min-h-0 flex-1 flex-col overflow-hidden text-code outline-none ${FILL} ${TEXT} ${
                long ? NUMBERS.long : NUMBERS.short
            }`}
            onKeyDown={onKeyDown}
            {...quotable}
        >
            <DriveQuoteLayer rootRef={rootRef} />
            <EditorProvider
                key={`${editorId}:${given.round}`}
                id={editorId}
                initialValue={given.text}
                showToolbar={false}
                codeOnly
                language={language}
            >
                <SharedEditor
                    id={editorId}
                    initialValue={given.text}
                    handleChange={onChange}
                    editorType="borderless"
                    disableDebounce
                    noProvider
                    editorProps={{
                        codeOnly: true,
                        // Else JSON and YAML are written again: no comments, other numbers.
                        exactText: true,
                        language,
                        showLineNumbers: true,
                        disableLongText: true,
                    }}
                />
            </EditorProvider>
        </div>
    )
}
