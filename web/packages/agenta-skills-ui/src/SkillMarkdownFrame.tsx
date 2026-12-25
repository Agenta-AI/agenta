import {useState} from "react"

import {
    MarkdownBodySkeleton,
    MarkdownEditor,
    MarkdownToolbarSkeleton,
} from "@agenta/entity-ui/drill-in"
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
                "md-doc flex min-w-0 flex-col rounded-control border border-solid",
                !readOnly && "focus-ring-field",
                fill && "h-full min-h-0 overflow-hidden",
                invalid ? "border-destructive" : "border-input",
            )}
        >
            <div className="relative flex min-h-10 min-w-0 shrink-0 items-center border-0 border-b border-solid border-border-muted px-2">
                <div ref={setTools} className="peer min-w-0 flex-1" />
                {/* The tools' shape holds the place until the editor puts them in. */}
                <MarkdownToolbarSkeleton className="absolute inset-y-0 left-2 hidden peer-empty:flex" />
            </div>
            <div
                className={cn(
                    "flex flex-col",
                    fill ? "min-h-0 flex-1" : "min-h-60 [&_.md-prose]:min-h-60",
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
                    inForm
                    // The rendered view only: no switch to the Markdown source.
                    view="rendered"
                    grow={fill}
                    loadingSkeleton={<MarkdownBodySkeleton />}
                />
            </div>
        </div>
    )
}
