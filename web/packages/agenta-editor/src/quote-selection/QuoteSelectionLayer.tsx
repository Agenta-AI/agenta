// Quote-to-reply over a `relative` pane: selection pill, note box, draft highlight.
import {useCallback, useEffect, useRef, useState, type ComponentType} from "react"

import {useT} from "@agenta/i18n"
import uiQuoteSelectionCatalog from "@agenta/i18n/catalogs/ui.quoteSelection"
import {locateQuote, type Quote} from "@agenta/shared/quotes"
import {generateId} from "@agenta/shared/utils"
import {hasCoarsePointer} from "@agenta/ui/hooks"
import {UnfoldPresence} from "@agenta/ui/layout"

import {QuoteNote, QuoteNoteField, type QuoteNoteBoxProps} from "./QuoteNote"
import {QuoteNoteSheet, TouchSheet} from "./QuoteNoteSheet"
import {QuoteToolbar} from "./QuoteToolbar"
import {addQuote, submitSessionMessage, useStagedQuotes} from "./store"
import {useDraftHighlight} from "./useQuoteHighlights"
import {
    rectIn,
    renderedSelection,
    useQuoteSelection,
    type QuoteCandidate,
} from "./useQuoteSelection"

const draftFrom = (candidate: QuoteCandidate): Quote => {
    const source = {...candidate.source}
    // A file quote carries the line range of the occurrence the user selected, or none.
    if (source.kind === "file" && candidate.sourceText) {
        const hit = locateQuote(
            candidate.sourceText,
            candidate.text,
            renderedSelection(candidate.target, candidate.range),
        )
        if (hit) {
            source.startLine = hit.startLine
            source.endLine = hit.endLine
        }
    }
    return {id: generateId(), text: candidate.text, note: "", staged: false, stale: false, source}
}

export const QuoteSelectionLayer = ({
    rootRef,
    sessionId,
    touch,
    replyOnSelect = false,
    NoteBox,
}: {
    rootRef: React.RefObject<HTMLElement | null>
    /** Null outside a conversation: nothing to reply into, so the layer stays inert. */
    sessionId: string | null
    touch?: boolean
    /** Selecting text opens its note at once. A touch screen keeps the Reply button. */
    replyOnSelect?: boolean
    /** The box the note is written in; without one, the plain field. */
    NoteBox?: ComponentType<QuoteNoteBoxProps>
}) => {
    const t = useT(uiQuoteSelectionCatalog)
    const [draft, setDraft] = useState<{quote: Quote; candidate: QuoteCandidate} | null>(null)
    const [announced, setAnnounced] = useState("")
    const staged = useStagedQuotes(sessionId)
    const returnFocusRef = useRef<HTMLElement | null>(null)
    const draftRange = draft?.candidate.range ?? null
    const draftId = draft?.quote.id

    const beginReply = useCallback((candidate: QuoteCandidate) => {
        returnFocusRef.current = document.activeElement as HTMLElement | null
        setDraft({quote: draftFrom(candidate), candidate})
    }, [])

    const {candidate, dismiss} = useQuoteSelection({
        rootRef,
        enabled: !!sessionId,
        replyOnSelect: replyOnSelect && !hasCoarsePointer(),
        onReply: beginReply,
    })

    // The native selection is gone once the note takes focus; this keeps the span visible.
    useDraftHighlight(draftRange, replyOnSelect ? "comment" : "quote")

    // The note rides with its span as the pane scrolls.
    useEffect(() => {
        if (!draftId || !draftRange) return
        const track = () => {
            const root = rootRef.current
            const rect = root ? rectIn(root, draftRange) : null
            if (!rect) return
            setDraft((held) =>
                held?.quote.id === draftId ? {...held, candidate: {...held.candidate, rect}} : held,
            )
        }
        window.addEventListener("resize", track)
        document.addEventListener("scroll", track, true)
        return () => {
            window.removeEventListener("resize", track)
            document.removeEventListener("scroll", track, true)
        }
    }, [draftId, draftRange, rootRef])

    // Capture and consume: Esc here must not also reach the stop-the-run listeners.
    useEffect(() => {
        if (!candidate || draft) return
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== "Escape") return
            e.preventDefault()
            dismiss()
        }
        document.addEventListener("keydown", onKey, true)
        return () => document.removeEventListener("keydown", onKey, true)
    }, [candidate, draft, dismiss])

    if (!sessionId) return null

    const root = rootRef.current
    const bounds = {width: root?.clientWidth ?? 0, height: root?.clientHeight ?? 0}
    const isTouch = touch ?? hasCoarsePointer()

    // A touch screen gets the bottom sheet; `touch` alone also marks large chat controls.
    const sheet = hasCoarsePointer()

    const returnFocus = () => {
        // A drag over the text leaves the focus on the page: the text itself takes it then.
        const opener = returnFocusRef.current
        const held = opener?.isConnected && opener !== document.body
        ;(held ? opener : rootRef.current)?.focus({preventScroll: true})
    }

    const finish = () => {
        setDraft(null)
        // A sheet holds the focus until it is gone, and gives it back itself.
        if (!sheet) returnFocus()
        window.getSelection()?.removeAllRanges()
    }

    const stage = (note: string) => {
        if (!draft) return
        addQuote(sessionId, {...draft.quote, note, staged: true})
        setAnnounced(t("ui.quoteSelection.quoteAdded", {count: staged.length + 1}))
        finish()
    }

    const Box = NoteBox ?? QuoteNoteField
    // Staged first, so the composer's send carries it with everything else held.
    const send = (note: string) => {
        stage(note)
        submitSessionMessage(sessionId)
    }

    return (
        <>
            {/* Ignored: it sits inside an editor's quotable body and is not file text. */}
            <div aria-live="polite" className="sr-only" data-quote-ignore="true">
                {announced}
            </div>
            <UnfoldPresence>
                {candidate && !draft ? (
                    <QuoteToolbar
                        key="bar"
                        anchor={candidate.rect}
                        bounds={bounds}
                        touch={isTouch}
                        onCopy={() => {
                            void navigator.clipboard?.writeText(candidate.range.toString())
                            dismiss()
                            window.getSelection()?.removeAllRanges()
                        }}
                        onReply={() => {
                            beginReply(candidate)
                            dismiss()
                        }}
                    />
                ) : null}
                {draft && !sheet ? (
                    <QuoteNote
                        key={draft.quote.id}
                        anchor={draft.candidate.rect}
                        bounds={bounds}
                        onCancel={finish}
                    >
                        <Box quote={draft.quote} onStage={stage} onSend={send} />
                    </QuoteNote>
                ) : null}
            </UnfoldPresence>
            {draft && sheet ? (
                NoteBox ? (
                    <TouchSheet
                        title={t("ui.quoteSelection.replyToSelection")}
                        onClose={finish}
                        returnFocus={returnFocus}
                    >
                        <NoteBox quote={draft.quote} onStage={stage} onSend={send} />
                    </TouchSheet>
                ) : (
                    <QuoteNoteSheet
                        key={draft.quote.id}
                        quote={draft.quote}
                        onStage={stage}
                        onSend={send}
                        onCancel={finish}
                    />
                )
            ) : null}
        </>
    )
}
