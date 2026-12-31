// Touch counterparts of the anchored note box and pin card: bottom sheets that sit on the keyboard.
import {useState, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import uiQuoteSelectionCatalog from "@agenta/i18n/catalogs/ui.quoteSelection"
import {readableQuoteText, truncateQuoteText, type Quote} from "@agenta/shared/quotes"
import {VIEWPORT_HEIGHT_VAR} from "@agenta/ui/hooks"
import {Button} from "@agenta/ui/ui"
import {Sheet, SheetContent, SheetHandle, SheetTitle} from "@agenta/ui/ui"
import {Quotes} from "@phosphor-icons/react"

// iOS lays the keyboard over the page; `useVisualViewportHeight` publishes the visible height.
const ABOVE_KEYBOARD = {bottom: `calc(100dvh - var(${VIEWPORT_HEIGHT_VAR}, 100dvh))`}

/** The bottom sheet a note or a comment opens in on a touch screen. */
export const TouchSheet = ({
    title,
    onClose,
    returnFocus,
    children,
}: {
    title: string
    onClose: () => void
    /** Where the focus goes when the sheet is gone; without it, back to what opened it. */
    returnFocus?: () => void
    children: ReactNode
}) => (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
        <SheetContent
            side="bottom"
            aria-describedby={undefined}
            data-quote-ignore="true"
            style={ABOVE_KEYBOARD}
            onCloseAutoFocus={
                returnFocus &&
                ((event) => {
                    event.preventDefault()
                    returnFocus()
                })
            }
            className="max-h-[70vh] gap-3 rounded-t-2xl border-0 px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-5 shadow-drawer-bottom"
        >
            <SheetTitle className="sr-only">{title}</SheetTitle>
            <SheetHandle />
            {children}
        </SheetContent>
    </Sheet>
)

const Excerpt = ({quote}: {quote: Quote}) => (
    <div className="flex gap-2.5 rounded-lg bg-foreground/5 px-3.5 py-3">
        <Quotes size={14} weight="fill" className="mt-[3px] shrink-0 text-muted-foreground" />
        <p className="m-0 line-clamp-3 text-label leading-5 text-muted-foreground">
            {truncateQuoteText(readableQuoteText(quote), 220)}
        </p>
    </div>
)

/** The note box on a touch screen. Without `onSend` it edits a staged note and only saves. */
export const QuoteNoteSheet = ({
    quote,
    initialNote,
    onStage,
    onSend,
    onCancel,
}: {
    quote: Quote
    initialNote?: string
    onStage: (note: string) => void
    onSend?: (note: string) => void
    onCancel: () => void
}) => {
    const t = useT(uiQuoteSelectionCatalog, commonCatalog)
    const [note, setNote] = useState(initialNote ?? "")
    return (
        <TouchSheet title={t("ui.quoteSelection.comment")} onClose={onCancel}>
            <Excerpt quote={quote} />
            <textarea
                autoFocus
                aria-label={t("ui.quoteSelection.comment")}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                onFocus={(e) => e.currentTarget.setSelectionRange(note.length, note.length)}
                rows={2}
                placeholder={t("ui.quoteSelection.askAboutThis")}
                className="min-h-11 w-full resize-none rounded-lg border border-solid border-border bg-transparent px-3 py-2.5 font-[inherit] text-label leading-6 text-foreground outline-none [field-sizing:content] placeholder:text-muted-foreground focus-ring-field"
            />
            {onSend ? (
                <div className="grid grid-cols-2 gap-2">
                    <Button variant="outline" className="h-11" onClick={() => onStage(note)}>
                        {t("ui.quoteSelection.addToMessage")}
                    </Button>
                    <Button className="h-11" onClick={() => onSend(note)}>
                        {t("ui.quoteSelection.sendNow")}
                    </Button>
                </div>
            ) : (
                <Button className="h-11" onClick={() => onStage(note)}>
                    {t("common.save")}
                </Button>
            )}
        </TouchSheet>
    )
}

/** A pin's details on a touch screen: the note, the excerpt, Edit and Delete. */
export const CommentSheet = ({
    quote,
    onEdit,
    onDelete,
    onClose,
}: {
    quote: Quote
    onEdit: () => void
    onDelete: () => void
    onClose: () => void
}) => {
    const t = useT(uiQuoteSelectionCatalog, commonCatalog)
    return (
        <TouchSheet title={t("ui.quoteSelection.comment")} onClose={onClose}>
            {quote.note ? (
                <p className="m-0 whitespace-pre-wrap text-body leading-6 text-foreground">
                    {quote.note}
                </p>
            ) : null}
            <Excerpt quote={quote} />
            <div className="grid grid-cols-2 gap-2">
                <Button variant="outline" className="h-11" onClick={onEdit}>
                    {t("common.edit")}
                </Button>
                <Button variant="destructive-ghost" className="h-11" onClick={onDelete}>
                    {t("common.delete")}
                </Button>
            </div>
        </TouchSheet>
    )
}
