import type {ReactNode} from "react"

import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {GroupLabel, LoadingButton} from "@agenta/ui/composed"
import {CheckIcon as Check} from "@agenta/ui/icons"
import {cn} from "@agenta/ui/ui"
import {Copy} from "@phosphor-icons/react"

import {useCopied} from "./CopyField"

export interface CodeBlockProps {
    /** Over the code, e.g. a file name. */
    label: string
    code: string
    /** The code's height cap, as a Tailwind class. No cap by default with `wrapBody`. */
    maxHeightClass?: string
    /** More actions on the label line, before Copy. */
    actions?: ReactNode
    /** Controls of the code, between the label and the code. */
    children?: ReactNode
    /** Runs when the browser refuses the copy. The code stays on screen to select either way. */
    onCopyError?: () => void
    /**
     * Wraps the scrolling code, for example in a `FieldFold`. The padding is then around the
     * wrapper, whose line height is the code's, so a fold of N lines cuts at a line.
     */
    wrapBody?: (body: ReactNode) => ReactNode
    "data-testid"?: string
}

/** Read-only code under a label with Copy, which is only an icon beside `actions` or `children`. */
export const CodeBlock = ({
    label,
    code,
    maxHeightClass,
    actions,
    children,
    onCopyError,
    wrapBody,
    "data-testid": testId,
}: CodeBlockProps) => {
    const t = useT(commonCatalog)
    const {copied, copy} = useCopied()
    const copyCode = async () => {
        if (!(await copy(code))) onCopyError?.()
    }
    const copyLabel = copied ? t("common.copied") : t("common.copy")
    const icon = copied ? <Check aria-hidden /> : <Copy aria-hidden />
    const body = (
        <pre
            className="m-0 whitespace-pre-wrap break-words font-mono text-code leading-5 text-foreground"
            data-testid={testId}
        >
            {code}
        </pre>
    )
    return (
        <div className="flex min-w-0 flex-col gap-1.5">
            {actions || children ? (
                <div className="flex min-w-0 items-center gap-1">
                    <div className="min-w-0 flex-1">
                        <GroupLabel>{label}</GroupLabel>
                    </div>
                    {actions}
                    <LoadingButton
                        variant="ghost"
                        size="icon-compact"
                        className="size-control-xs shrink-0"
                        aria-label={copyLabel}
                        tooltip={copyLabel}
                        onClick={() => void copyCode()}
                    >
                        {icon}
                    </LoadingButton>
                </div>
            ) : (
                <GroupLabel
                    action={{
                        kind: "text",
                        label: copyLabel,
                        icon,
                        onSelect: () => void copyCode(),
                    }}
                >
                    {label}
                </GroupLabel>
            )}
            {children}
            {wrapBody ? (
                <div className="min-w-0 rounded-lg border border-solid border-border bg-background px-3 py-2.5 leading-5">
                    {wrapBody(
                        <div className={cn("ag-scroll-quiet overflow-auto", maxHeightClass)}>
                            {body}
                        </div>,
                    )}
                </div>
            ) : (
                <div
                    className={cn(
                        "ag-scroll-quiet overflow-auto rounded-lg bg-muted px-3 py-2.5",
                        maxHeightClass ?? "max-h-64",
                    )}
                >
                    {body}
                </div>
            )}
        </div>
    )
}
