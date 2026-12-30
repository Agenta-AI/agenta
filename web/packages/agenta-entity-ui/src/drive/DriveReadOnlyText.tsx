import {type ReactNode, useMemo, useRef} from "react"

import type {DriveFileKind} from "@agenta/entities/drive"

import {useDriveFileText} from "./driveFileSource"
import {DriveMarkdown} from "./driveMarkdown"
import {DriveQuoteLayer} from "./DriveQuoteLayer"
import type {DriveOpenFile} from "./openFile"
import {PreviewLoadError} from "./previews/PreviewLoadError"
import {LinesSkeleton} from "./previews/PreviewSkeleton"
import {useRetryDriveFile} from "./previews/useRetryDriveFile"
import {useQuotableFile} from "./quotable"
import {useDriveAnchorClickCapture} from "./useDriveLinkClick"

/** One long line of JSON has no lines to read. */
const readable = (text: string, path: string): string => {
    if (!/\.json$/i.test(path)) return text
    try {
        return JSON.stringify(JSON.parse(text), null, 2)
    } catch {
        return text
    }
}

/** Code beside its line numbers; a long line scrolls, and the numbers stay. */
const NumberedCode = ({text, quotable}: {text: string; quotable: object}) => {
    const numbers = useMemo(
        () => Array.from({length: text.split("\n").length}, (_, i) => i + 1).join("\n"),
        [text],
    )
    return (
        <div className="flex w-max min-w-full py-3 font-mono text-code leading-5">
            <pre
                aria-hidden
                className="sticky left-0 z-10 m-0 box-border min-w-13 shrink-0 select-none bg-background pr-3 pl-4 text-right font-[inherit] text-muted-foreground"
            >
                {numbers}
            </pre>
            <pre className="m-0 whitespace-pre pr-4 font-[inherit] text-foreground" {...quotable}>
                {text}
            </pre>
        </div>
    )
}

/** Where the text comes from, for the body that publishes the header. */
export const useReadOnlyText = (file: DriveOpenFile) => {
    const {data, isPending} = useDriveFileText(file.mount, file.path)
    const {retry, retrying} = useRetryDriveFile(file.mount, file.path)
    const text = typeof data === "string" ? data : null
    return {text, retry, retrying, failed: retrying || (!isPending && text === null)}
}

/** The read view of a text file. */
export function DriveReadOnlyText({
    file,
    kind,
    source: {text, retry, retrying, failed},
    onNavigate,
    linkExists,
}: {
    file: DriveOpenFile
    kind: DriveFileKind
    source: ReturnType<typeof useReadOnlyText>
    onNavigate?: (path: string) => void
    linkExists?: (path: string) => boolean
}) {
    const rootRef = useRef<HTMLDivElement>(null)
    const onClickCapture = useDriveAnchorClickCapture(file.displayPath, onNavigate, linkExists)
    // The file's own text: a quote's lines are the file's.
    const quotable = useQuotableFile(file.mount, file.path, file.displayPath, text ?? undefined)
    const shown = useMemo(() => (text === null ? "" : readable(text, file.path)), [text, file.path])
    if (failed) return <PreviewLoadError retry={retry} retrying={retrying} />
    if (text === null) return <LinesSkeleton />

    let body: ReactNode
    if (kind === "markdown")
        body = (
            <div className="px-4 pt-4 pb-6" onClickCapture={onClickCapture} {...quotable}>
                <DriveMarkdown content={text} className="!text-body" />
            </div>
        )
    else if (kind === "text")
        body = (
            <pre
                className="m-0 whitespace-pre-wrap break-words px-4 py-3 font-mono text-code leading-5 text-foreground"
                {...quotable}
            >
                {text}
            </pre>
        )
    else body = <NumberedCode text={shown} quotable={quotable} />
    return (
        <div
            ref={rootRef}
            tabIndex={-1}
            className="relative flex min-h-0 flex-1 flex-col outline-none"
        >
            <DriveQuoteLayer rootRef={rootRef} />
            <div className="min-h-0 flex-1 overflow-auto">{body}</div>
        </div>
    )
}
