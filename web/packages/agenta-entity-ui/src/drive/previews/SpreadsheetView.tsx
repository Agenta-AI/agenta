import {useEffect, useState} from "react"

import {
    getQuotes,
    type PreviewCommentTarget,
    useQuoteReveal,
} from "@agenta/editor/quote-selection"
import {useT} from "@agenta/i18n"
import drivePreviewCatalog from "@agenta/i18n/catalogs/entityUi.drivePreview"
import {Tabs, TabsList, TabsTrigger} from "@agenta/ui/ui"

import {usePreviewCommentSession} from "../previewCommentMode"
import {SheetFooter} from "../SheetGrid"
import type {Workbook} from "../workbook"

import {CommentableTable} from "./CommentableTable"

/** A workbook: one sheet's table, and the tabs of all sheets under it. */
export const SpreadsheetView = ({
    workbook,
    target,
}: {
    workbook: Workbook
    /** The file comments attach to. */
    target: PreviewCommentTarget
}) => {
    const t = useT(drivePreviewCatalog)
    const [active, setActive] = useState(0)
    // A chip asked for a comment on another sheet: show that sheet first.
    const sessionId = usePreviewCommentSession()
    const reveal = useQuoteReveal(sessionId)
    useEffect(() => {
        if (!reveal || !sessionId) return
        const quote = getQuotes(sessionId).find((held) => held.id === reveal.id)
        if (quote?.source.kind !== "preview") return
        if (quote.source.path !== target.path || quote.source.mountId !== target.mountId) return
        const {anchor} = quote.source
        if (anchor.type !== "cells") return
        const at = workbook.sheets.findIndex((s) => s.name === (anchor.sheet ?? ""))
        if (at !== -1) setActive(at)
    }, [reveal, sessionId, target.path, target.mountId, workbook])
    const index = Math.min(active, workbook.sheets.length - 1)
    const sheet = workbook.sheets[index]
    return (
        <div className="flex min-h-0 flex-1 flex-col">
            <CommentableTable key={index} workbook={workbook} sheet={sheet} target={target} />
            <SheetFooter sheet={sheet}>
                <Tabs
                    value={String(index)}
                    onValueChange={(value) => setActive(Number(value))}
                    className="min-w-0"
                >
                    <div className="w-fit max-w-full overflow-x-auto rounded-lg [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                        <TabsList
                            variant="track"
                            aria-label={t("entityUi.drivePreview.sheets")}
                            className="min-w-max justify-start gap-0.5"
                        >
                            {workbook.sheets.map((s, i) => (
                                <TabsTrigger
                                    key={i}
                                    value={String(i)}
                                    className={`flex-none ${i === index ? "font-medium" : ""}`}
                                >
                                    {s.name}
                                </TabsTrigger>
                            ))}
                        </TabsList>
                    </div>
                </Tabs>
            </SheetFooter>
        </div>
    )
}
