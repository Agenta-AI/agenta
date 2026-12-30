import {useMemo} from "react"

import {useDriveFileText} from "../driveFileSource"
import type {DriveOpenFile} from "../openFile"
import {previewTarget} from "../previewCommentMode"
import {SheetFooter} from "../SheetGrid"
import type {Workbook} from "../workbook"

import {CommentableTable} from "./CommentableTable"
import {csvCell, parseCsv} from "./csv"
import {NoPreview} from "./NoPreview"
import {PreviewLoadError} from "./PreviewLoadError"
import {LinesSkeleton} from "./PreviewSkeleton"
import {usePreviewChrome} from "./usePreviewChrome"
import {useRetryDriveFile} from "./useRetryDriveFile"

const ROW_CAP = 500

/** One unnamed sheet at A1, so its cells take comments like a spreadsheet's. */
const toWorkbook = (text: string, path: string): Workbook => {
    const {rows, total} = parseCsv(text, ROW_CAP, /\.tsv$/i.test(path) ? "\t" : ",")
    return {
        sheets: [
            {
                name: "",
                rows: rows.map((row) => row.map(csvCell)),
                size: {
                    rows: total,
                    columns: rows.reduce((width, row) => Math.max(width, row.length), 0),
                },
                origin: {r: 0, c: 0},
            },
        ],
    }
}

export const CsvPreview = ({file}: {file: DriveOpenFile}) => {
    const {data, isPending} = useDriveFileText(file.mount, file.path)
    const {retry, retrying} = useRetryDriveFile(file.mount, file.path)
    const text = typeof data === "string" ? data : null
    const workbook = useMemo(
        () => (text === null ? null : toWorkbook(text, file.path)),
        [text, file.path],
    )
    const failed = retrying || (!isPending && text === null)
    const empty = workbook !== null && workbook.sheets[0].rows.length === 0
    usePreviewChrome({commentable: !failed && !empty})

    if (failed) return <PreviewLoadError retry={retry} retrying={retrying} />
    if (!workbook) return <LinesSkeleton />
    if (empty) return <NoPreview file={file} reason="unreadable" />
    const [sheet] = workbook.sheets
    return (
        <div className="flex min-h-0 flex-1 flex-col">
            <CommentableTable
                workbook={workbook}
                sheet={sheet}
                target={previewTarget(file.path, file.displayPath, file.mount?.id)}
                stickyFirstRow
            />
            <SheetFooter sheet={sheet} />
        </div>
    )
}
