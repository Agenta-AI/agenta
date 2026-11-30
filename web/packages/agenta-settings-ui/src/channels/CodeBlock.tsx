import {useEffect, useState, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {Button} from "@agenta/ui/ui"
import {copyToClipboard} from "@agenta/ui/utils"
import {Check, Copy} from "@phosphor-icons/react"

export interface CodeBlockProps {
    /** Shown in the header, e.g. a file name. */
    label: string
    code: string
    /** Wrap long lines instead of scrolling sideways. */
    wrap?: boolean
    /** The body's height cap, as a Tailwind class. No cap by default when `wrapBody` is set. */
    maxHeightClass?: string
    /** More header actions, shown before Copy. */
    actions?: ReactNode
    /** Runs when the browser refuses the copy. Without it the code just stays on screen. */
    onCopyError?: () => void
    /**
     * Wraps the scrolling code, for example in a `FieldFold`. The padding and the background then
     * sit around the wrapper, so what it adds below the code lines up with it, and the wrapper's
     * line height is the code's, so a fold of N lines cuts at a line.
     */
    wrapBody?: (body: ReactNode) => ReactNode
    "data-testid"?: string
}

/** Read-only code with a header (label and Copy) and a thin, hover-only scrollbar. */
export const CodeBlock = ({
    label,
    code,
    wrap = false,
    maxHeightClass,
    actions,
    onCopyError,
    wrapBody,
    "data-testid": testId,
}: CodeBlockProps) => {
    const t = useT(commonCatalog)
    const [copied, setCopied] = useState(false)

    useEffect(() => {
        if (!copied) return
        const timer = setTimeout(() => setCopied(false), 1500)
        return () => clearTimeout(timer)
    }, [copied])

    const copy = async () => {
        // When the copy fails, the code stays on screen to select by hand.
        if (await copyToClipboard(code)) setCopied(true)
        else onCopyError?.()
    }

    /* The scroll sits on a div: a global rule gives every <pre> a wide scrollbar. */
    const body = (
        <div
            className={`ag-scroll-quiet overflow-auto ${maxHeightClass ?? (wrapBody ? "" : "max-h-64")}`}
        >
            <pre
                className={`m-0 text-code text-foreground ${wrapBody ? "leading-5" : "p-3 leading-relaxed"} ${
                    wrap ? "whitespace-pre-wrap" : "w-max min-w-full whitespace-pre"
                }`}
                data-testid={testId}
            >
                {code}
            </pre>
        </div>
    )

    return (
        <div className="min-w-0 overflow-hidden rounded-lg border border-solid border-border">
            <div className="flex items-center justify-between border-0 border-b border-solid border-border bg-muted py-1.5 pl-3 pr-2 text-meta text-muted-foreground">
                {label}
                <div className="flex items-center gap-1">
                    {actions}
                    <Button variant="ghost" size="xs" onClick={() => void copy()}>
                        {copied ? (
                            <Check data-icon="inline-start" />
                        ) : (
                            <Copy data-icon="inline-start" />
                        )}
                        {copied ? t("common.copied") : t("common.copy")}
                    </Button>
                </div>
            </div>
            {wrapBody ? <div className="bg-background p-3 leading-5">{wrapBody(body)}</div> : body}
        </div>
    )
}
