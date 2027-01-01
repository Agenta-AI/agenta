import {useRef, useState} from "react"

import {
    PreviewCommentLayer,
    type PreviewCommentTarget,
    usePreviewComments,
} from "@agenta/editor/quote-selection"
import {useT} from "@agenta/i18n"
import drivePreviewCatalog from "@agenta/i18n/catalogs/entityUi.drivePreview"
import {EmptyBlock} from "@agenta/ui/composed"
import {TableIcon} from "@phosphor-icons/react"

import {rangeToBox} from "../cellAddress"
import {usePreviewCommentMode, usePreviewCommentSession} from "../previewCommentMode"
import {SheetGrid} from "../SheetGrid"
import {useSheetComments} from "../spreadsheetComments"
import type {Sheet, Workbook} from "../workbook"

/** A sheet's table that takes cell comments in comment mode. */
export const CommentableTable = ({
    workbook,
    sheet,
    target,
    stickyFirstRow,
}: {
    workbook: Workbook
    sheet: Sheet
    /** The file comments attach to. */
    target: PreviewCommentTarget
    stickyFirstRow?: boolean
}) => {
    const t = useT(drivePreviewCatalog)
    const sessionId = usePreviewCommentSession()
    const {enabled} = usePreviewCommentMode()
    const rootRef = useRef<HTMLDivElement>(null)
    const comments = usePreviewComments(sessionId, target)
    const [noteOpen, setNoteOpen] = useState(false)
    const {selection, pick, onPickConsumed, onDraftClose, pinRects} = useSheetComments({
        rootRef,
        workbook,
        sheet,
        comments,
        enabled: enabled && !!sessionId,
    })
    return (
        <div ref={rootRef} className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
            {sheet.rows.length > 0 ? (
                <SheetGrid
                    rows={sheet.rows}
                    origin={sheet.origin}
                    comments={selection && {...selection, held: noteOpen}}
                    stickyFirstRow={stickyFirstRow}
                />
            ) : (
                <div className="px-4 pt-2">
                    <EmptyBlock
                        icon={<TableIcon aria-hidden />}
                        title={t("entityUi.drivePreview.sheetEmpty")}
                    />
                </div>
            )}
            <PreviewCommentLayer
                rootRef={rootRef}
                sessionId={sessionId}
                target={target}
                pick={pick}
                onPickConsumed={onPickConsumed}
                onDraftClose={onDraftClose}
                onNoteChange={setNoteOpen}
                onRevealPin={({source: {anchor}}) => {
                    const box =
                        anchor.type === "cells" ? rangeToBox(sheet.origin, anchor.range) : null
                    if (!box) return
                    rootRef.current
                        ?.querySelector(`[data-row="${box.top}"][data-col="${box.left}"]`)
                        ?.scrollIntoView({block: "center", inline: "nearest"})
                }}
                commenting={enabled}
                pinRects={pinRects}
            />
        </div>
    )
}
