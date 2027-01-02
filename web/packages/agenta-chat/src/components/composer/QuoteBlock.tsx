import {useT} from "@agenta/i18n"
import chatComposerQuotesCatalog from "@agenta/i18n/catalogs/chat.composerQuotes"
import {
    formatLineRange,
    formatPreviewChipLocation,
    truncateQuoteText,
    type Quote,
} from "@agenta/shared/quotes"
import {WarningIcon as Warning} from "@agenta/ui/icons"
import {cn, LIFT} from "@agenta/ui/styles"
import {X} from "@phosphor-icons/react"

import {ComposerTip} from "./ComposerTip"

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

/** A quote: a 1px bar, where it came from, its words, and a remove button once it is staged. */
export const QuoteBlock = ({
    quote,
    onRemove,
    onOpen,
    from,
    oneLine = false,
}: {
    quote: Quote
    onRemove?: () => void
    onOpen?: () => void
    /** Names the source of a quote that is not from a file. */
    from?: string
    oneLine?: boolean
}) => {
    const t = useT(chatComposerQuotesCatalog)
    const origin = quoteOrigin(quote)
    const note = quote.note.trim()
    // The note is what the user asked; without it here they retype it.
    const body = truncateQuoteText(note || quote.text, 240)
    // The board sets the file and its lines apart with a gap, not a dot.
    const source = origin
        ? [origin.fileName, origin.location].filter((part): part is string => !!part)
        : from
          ? [from]
          : []
    const text = (
        <span
            className={cn(
                "flex min-w-0 flex-1 flex-col",
                LIFT.label,
                "in-data-[phone-scale]:[translate:0_0.45px]",
            )}
        >
            {source.length > 0 || quote.stale ? (
                <span className="flex items-center gap-1.5 text-caption font-medium text-muted-foreground in-data-[phone-scale]:text-detail in-data-[phone-scale]:font-medium">
                    {source.length > 0 ? (
                        <span className="flex min-w-0 gap-2">
                            {source.map((part, index) => (
                                <span key={part} className={index === 0 ? "truncate" : "shrink-0"}>
                                    {part}
                                </span>
                            ))}
                        </span>
                    ) : null}
                    {quote.stale ? (
                        // Muted, not red: the quote still sends (quote-many).
                        <span className="flex shrink-0 items-center gap-1">
                            <Warning size={12} aria-hidden />
                            {t("chat.composerQuotes.changed")}
                        </span>
                    ) : null}
                </span>
            ) : null}
            <span
                className={cn(
                    "text-body-sm text-muted-foreground in-data-[phone-scale]:text-body in-data-[phone-scale]:leading-5.5",
                    oneLine ? "truncate" : "line-clamp-2",
                )}
            >
                {body}
            </span>
        </span>
    )
    return (
        <div
            title={origin?.displayPath}
            className="ag-enter flex w-full items-stretch gap-2 rounded-md bg-secondary py-1.5 pl-2.5 pr-1"
        >
            <span aria-hidden className="w-px shrink-0 bg-foreground/22" />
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
            {onRemove ? (
                <ComposerTip title={t("chat.composerQuotes.removeQuote")} align="end">
                    <button
                        type="button"
                        onClick={onRemove}
                        aria-label={t("chat.composerQuotes.removeQuote")}
                        className="flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-sm border-0 bg-transparent p-0 text-muted-foreground transition-colors duration-fast hover:bg-accent hover:text-foreground focus-ring"
                    >
                        <X size={12} aria-hidden />
                    </button>
                </ComposerTip>
            ) : null}
        </div>
    )
}
