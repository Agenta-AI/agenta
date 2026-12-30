import {useEffect, useState} from "react"

import type {DriveOpenFile} from "../openFile"
import {previewTarget} from "../previewCommentMode"
import type {Workbook} from "../workbook"

import {NoPreview} from "./NoPreview"
import {PreviewLoadError} from "./PreviewLoadError"
import {LinesSkeleton} from "./PreviewSkeleton"
import {SpreadsheetView} from "./SpreadsheetView"
import {usePreviewBlob} from "./usePreviewBlob"
import {usePreviewChrome} from "./usePreviewChrome"

type ParsedWorkbook =
    | {status: "ready"; workbook: Workbook}
    | {status: "unreadable"}
    | {status: "too-large"}

/** Parses the blob with SheetJS, loaded on first use; undefined while parsing. */
function useWorkbook(blob: Blob | null): ParsedWorkbook | undefined {
    const [parsed, setParsed] = useState<{blob: Blob; state: ParsedWorkbook} | null>(null)
    useEffect(() => {
        if (!blob) return
        let cancelled = false
        Promise.all([import("../workbook"), blob.arrayBuffer()])
            .then(([{parseWorkbook}, bytes]): ParsedWorkbook => {
                const workbook = parseWorkbook(bytes)
                return workbook.sheets.length ? {status: "ready", workbook} : {status: "unreadable"}
            })
            .catch(
                (error: unknown): ParsedWorkbook =>
                    error instanceof Error && "unpackedBytes" in error
                        ? {status: "too-large"}
                        : {status: "unreadable"},
            )
            .then((state) => !cancelled && setParsed({blob, state}))
        return () => {
            cancelled = true
        }
    }, [blob])
    return parsed && parsed.blob === blob ? parsed.state : undefined
}

export const SpreadsheetPreview = ({file}: {file: DriveOpenFile}) => {
    const {blob, tooLarge, failed, retry, retrying} = usePreviewBlob(file, "spreadsheet")
    const parsed = useWorkbook(blob)
    const noPreview = tooLarge
        ? "too-large"
        : parsed === undefined || parsed.status === "ready"
          ? null
          : parsed.status
    usePreviewChrome({commentable: !failed && !noPreview})

    if (failed) return <PreviewLoadError retry={retry} retrying={retrying} />
    if (noPreview) return <NoPreview file={file} reason={noPreview} />
    if (parsed?.status !== "ready") return <LinesSkeleton />
    return (
        <SpreadsheetView
            workbook={parsed.workbook}
            target={previewTarget(file.path, file.displayPath, file.mount?.id)}
        />
    )
}
