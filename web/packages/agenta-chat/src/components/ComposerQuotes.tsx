import type {Quote} from "@agenta/shared/quotes"

import {QuoteBlock} from "./composer/QuoteBlock"

interface ComposerQuotesProps {
    quotes: Quote[]
    onRemove: (id: string) => void
    /** Show a preview comment on its file, where its pin card can edit or delete it. */
    onOpen?: (id: string) => void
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
