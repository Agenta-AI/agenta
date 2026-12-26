import {useState} from "react"

import {MarkdownEditor, SkillTextSkeleton} from "@agenta/entity-ui/drill-in"
import {cn} from "@agenta/ui/styles"

/** One bordered markdown box: the formatting tools in a band, then the text. */
export function SkillMarkdownFrame({
    "aria-label": ariaLabel,
    autoFocus,
    value,
    onChange,
    placeholder,
    readOnly = false,
    invalid = false,
    fill = false,
}: {
    "aria-label": string
    autoFocus?: boolean
    value: string
    onChange: (next: string) => void
    placeholder: string
    readOnly?: boolean
    invalid?: boolean
    /** Take the parent's height and scroll inside, instead of growing with the text. */
    fill?: boolean
}) {
    const [tools, setTools] = useState<HTMLDivElement | null>(null)
    return (
        // Drawn as a field: the Description box above uses the same border, radius and focus ring.
        <div
            aria-invalid={invalid || undefined}
            className={cn(
                "md-doc flex min-w-0 flex-col rounded-lg border border-solid",
                !readOnly && "focus-ring-field",
                fill && "h-full min-h-0 overflow-hidden",
                invalid ? "border-destructive" : "border-input",
                // The whole box is dim, as an off field; a phone's read-only text stays easy to read.
                readOnly && fill && "border-input/50",
            )}
        >
            <div className="box-border flex h-8.75 min-w-0 shrink-0 items-center border-0 border-b border-solid border-border-muted px-0.75">
                <div ref={setTools} className="min-w-0 flex-1" />
            </div>
            <div
                className={cn(
                    "flex flex-col",
                    fill ? "min-h-0 flex-1" : "min-h-60 [&_.md-prose]:min-h-60",
                    readOnly && fill && "opacity-50",
                )}
            >
                <MarkdownEditor
                    aria-label={ariaLabel}
                    autoFocus={autoFocus}
                    value={value}
                    onChange={onChange}
                    placeholder={placeholder}
                    disabled={readOnly}
                    toolbarContainer={tools}
                    toolbarVariant="field"
                    inForm
                    // The rendered view only: no switch to the Markdown source.
                    view="rendered"
                    grow={fill}
                    loadingSkeleton={<SkillTextSkeleton />}
                />
            </div>
        </div>
    )
}
