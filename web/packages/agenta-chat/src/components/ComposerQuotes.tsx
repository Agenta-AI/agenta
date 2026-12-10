import {useT} from "@agenta/i18n"
import chatComposerQuotesCatalog from "@agenta/i18n/catalogs/chat.composerQuotes"
import {
    formatLineRange,
    formatPreviewChipLocation,
    truncateQuoteText,
    type Quote,
} from "@agenta/shared/quotes"
import {SimpleTooltip} from "@agenta/ui/composed"
import {Warning, X} from "@phosphor-icons/react"

interface ComposerQuotesProps {
    quotes: Quote[]
    onRemove: (id: string) => void
    /** Show a preview comment on its file, where its pin card can edit or delete it. */
    onOpen?: (id: string) => void
}

const quoteOrigin = (quote: Quote) => {
    const {source} = quote
    if (source.kind === "file")
        return {
            displayPath: source.displayPath,
            fileName: source.fileName,
            location: formatLineRange(source.startLine, source.endLine),
        }
    if (source.kind === "preview")
        return {
            displayPath: source.displayPath,
            fileName: source.fileName,
            location: formatPreviewChipLocation(source.anchor),
        }
    return null
}

/** One staged quote: a 2px bar, where it came from, two lines of it, and a remove button. */
const QuoteBlock = ({
    quote,
    onRemove,
    onOpen,
}: {
    quote: Quote
    onRemove: () => void
    onOpen?: () => void
}) => {
    const t = useT(chatComposerQuotesCatalog)
    const origin = quoteOrigin(quote)
    const note = quote.note.trim()
    // The note is what the user asked; without it here they retype it.
    const body = truncateQuoteText(note || quote.text, 240)
    const source = origin
        ? `${origin.fileName}${origin.location ? ` · ${origin.location}` : ""}`
        : quote.source.kind === "message"
          ? t("chat.composerQuotes.fromReply")
          : null
    const text = (
        <span className="flex min-w-0 flex-1 flex-col">
            {source || quote.stale ? (
                <span className="flex items-center gap-1.5 text-caption font-medium text-muted-foreground">
                    {source ? <span className="truncate">{source}</span> : null}
                    {quote.stale ? (
                        // Muted, not red: the quote still sends (quote-many).
                        <span className="flex shrink-0 items-center gap-1">
                            <Warning size={12} aria-hidden />
                            {t("chat.composerQuotes.changed")}
                        </span>
                    ) : null}
                </span>
            ) : null}
            <span className="line-clamp-2 text-body-sm text-muted-foreground">{body}</span>
        </span>
    )
    return (
        <div
            title={origin?.displayPath}
            className="ag-enter flex w-full items-stretch gap-2 rounded-md bg-secondary py-1.5 pl-2.5 pr-1"
        >
            <span aria-hidden className="w-0.5 shrink-0 rounded-[1px] bg-foreground/22" />
            {onOpen && quote.source.kind === "preview" ? (
                <button
                    type="button"
                    onClick={onOpen}
                    aria-label={t("chat.composerQuotes.showComment")}
                    className="flex min-w-0 flex-1 cursor-pointer border-0 bg-transparent p-0 text-left focus-ring"
                >
                    {text}
                </button>
            ) : (
                text
            )}
            <SimpleTooltip title={t("chat.composerQuotes.removeQuote")}>
                <button
                    type="button"
                    onClick={onRemove}
                    aria-label={t("chat.composerQuotes.removeQuote")}
                    className="flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-sm border-0 bg-transparent p-0 text-muted-foreground transition-colors duration-fast hover:bg-accent hover:text-foreground focus-ring"
                >
                    <X size={12} aria-hidden />
                </button>
            </SimpleTooltip>
        </div>
    )
}

/** The staged quotes, one block each, above the field. */
const ComposerQuotes = ({quotes, onRemove, onOpen}: ComposerQuotesProps) => {
    if (quotes.length === 0) return null
    return (
        <div className="flex flex-col gap-1 px-2 pt-2">
            {quotes.map((quote) => (
                <QuoteBlock
                    key={quote.id}
                    quote={quote}
                    onRemove={() => onRemove(quote.id)}
                    onOpen={onOpen ? () => onOpen(quote.id) : undefined}
                />
            ))}
        </div>
    )
}

export default ComposerQuotes
