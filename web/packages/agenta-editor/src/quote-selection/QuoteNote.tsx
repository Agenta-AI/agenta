// Note box under a quoted span. Enter stages, ⌘/Ctrl+Enter sends, Esc or an outside press cancels.
import {useEffect, useLayoutEffect, useRef, useState, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import uiQuoteSelectionCatalog from "@agenta/i18n/catalogs/ui.quoteSelection"
import {truncateQuoteText, type Quote} from "@agenta/shared/quotes"
import {Unfold} from "@agenta/ui/layout"
import {ShortcutKeys} from "@agenta/ui/shortcuts"
import {Button} from "@agenta/ui/ui"
import {Tooltip, TooltipContent, TooltipProvider, TooltipTrigger} from "@agenta/ui/ui"
import {ArrowUp, Quotes} from "@phosphor-icons/react"

// The press that closed a note; the surface under it must not start a new pick from it.
const closingPresses = new WeakSet<Event>()
export const pressClosedNote = (event: Event): boolean => closingPresses.has(event)

const GAP = 8
const WIDTH = 320
// Long enough that moving through to the button does not flash it.
const TOOLTIP_DELAY_MS = 700

/** What every note box takes: the frame around it decides where it sits. */
export interface QuoteNoteBoxProps {
    quote: Quote
    /** Add the quote to the composer, to go out with the message. */
    onStage: (note: string) => void
    /** Send the reply now. */
    onSend: (note: string) => void
    /** Prefilled text when editing a staged note. */
    initialNote?: string
}

/** The plain note box: the excerpt, one field and one button. */
export const QuoteNoteField = ({quote, onStage, onSend, initialNote}: QuoteNoteBoxProps) => {
    const t = useT(uiQuoteSelectionCatalog)
    const inputRef = useRef<HTMLTextAreaElement>(null)
    const [note, setNote] = useState(initialNote ?? "")
    useLayoutEffect(() => inputRef.current?.focus({preventScroll: true}), [])
    return (
        <>
            {/* A foreground tint: dark mode's muted and popover are the same color. */}
            <div className="flex gap-2.5 bg-foreground/5 px-3.5 py-3">
                <Quotes
                    size={14}
                    weight="fill"
                    className="mt-[3px] shrink-0 text-muted-foreground"
                />
                <p className="m-0 line-clamp-2 text-label leading-5 text-muted-foreground">
                    {truncateQuoteText(quote.text, 220)}
                </p>
            </div>
            <div className="flex flex-col gap-1 px-3.5 pb-2.5 pt-3">
                <textarea
                    ref={inputRef}
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    onKeyDown={(e) => {
                        if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return
                        e.preventDefault()
                        if (e.metaKey || e.ctrlKey) onSend(note)
                        else onStage(note)
                    }}
                    rows={2}
                    placeholder={t("ui.quoteSelection.askAboutThis")}
                    className="max-h-32 min-h-10 resize-none border-0 bg-transparent p-0 font-[inherit] text-label leading-5 text-popover-foreground outline-none [field-sizing:content] placeholder:text-muted-foreground"
                />
                <TooltipProvider delayDuration={TOOLTIP_DELAY_MS}>
                    <Tooltip>
                        <TooltipTrigger asChild>
                            <Button
                                size="icon-sm"
                                className="self-end"
                                aria-label={t("ui.quoteSelection.addToMessage")}
                                aria-keyshortcuts="Enter"
                                onClick={() => onStage(note)}
                            >
                                <ArrowUp />
                            </Button>
                        </TooltipTrigger>
                        <TooltipContent>
                            <span className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1">
                                {t("ui.quoteSelection.addToMessage")}
                                <ShortcutKeys chord={{key: "↵"}} tone="inverse" aria-hidden />
                                {t("ui.quoteSelection.sendNow")}
                                <ShortcutKeys
                                    chord={{modifiers: ["mod"], key: "↵"}}
                                    tone="inverse"
                                    aria-hidden
                                />
                            </span>
                        </TooltipContent>
                    </Tooltip>
                </TooltipProvider>
            </div>
        </>
    )
}

export interface QuoteNoteProps {
    anchor: {top: number; left: number; bottom: number}
    bounds: {width: number; height: number}
    onCancel: () => void
    children: ReactNode
}

/** The box anchored to a selection: below it, or above when there is no room. */
export const QuoteNote = ({anchor, bounds, onCancel, children}: QuoteNoteProps) => {
    const t = useT(uiQuoteSelectionCatalog)
    const ref = useRef<HTMLDivElement>(null)
    const [height, setHeight] = useState(0)

    const cancelRef = useRef(onCancel)
    cancelRef.current = onCancel

    useLayoutEffect(() => {
        const box = ref.current
        setHeight(box?.offsetHeight ?? 0)
        // The note grows with its text, so the flip and clamp must follow the new height.
        if (!box || typeof ResizeObserver === "undefined") return
        const observer = new ResizeObserver(() => setHeight(box.offsetHeight))
        observer.observe(box)
        return () => observer.disconnect()
    }, [])

    // Bound once: the box re-renders every scroll frame while it tracks its span.
    useEffect(() => {
        const onDown = (e: PointerEvent) => {
            if (ref.current?.contains(e.target as Node)) return
            closingPresses.add(e)
            cancelRef.current()
        }
        document.addEventListener("pointerdown", onDown, true)
        return () => document.removeEventListener("pointerdown", onDown, true)
    }, [])

    const width = Math.min(WIDTH, Math.max(bounds.width - GAP * 2, 200))
    const below = anchor.bottom + GAP
    const flipped = height > 0 && below + height > bounds.height && anchor.top - height - GAP > GAP
    // Clamped both ways: in a short pane the note covers its anchor rather than hide its input.
    const top = Math.max(
        Math.min(flipped ? anchor.top - height - GAP : below, bounds.height - height - GAP),
        GAP,
    )
    const left = Math.min(
        Math.max(anchor.left - width / 2, GAP),
        Math.max(bounds.width - width - GAP, GAP),
    )

    return (
        <Unfold
            ref={ref}
            from={flipped ? "bottom" : "top"}
            data-quote-ignore="true"
            role="dialog"
            aria-label={t("ui.quoteSelection.replyToSelection")}
            className="absolute z-30 flex flex-col overflow-hidden rounded-lg bg-popover shadow-overlay"
            style={{top, left, width}}
            onKeyDown={(e) => {
                // The recorder takes its own Escape first: it drops the words, not the note.
                if (e.key === "Escape" && !e.defaultPrevented) {
                    e.preventDefault()
                    e.stopPropagation()
                    onCancel()
                }
            }}
        >
            {children}
        </Unfold>
    )
}
