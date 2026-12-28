import {useId, useState, type ReactNode} from "react"

import {HeightCollapse} from "@agenta/ui/layout"
import {Button, cn, CollapseCaret} from "@agenta/ui/ui"

/** A request on the run's timeline: what it waits for or came to, and at most one action. */
export const RequestRow = ({
    words,
    tone = "default",
    detail,
    action,
}: {
    words: string
    tone?: "default" | "danger"
    /** Why it failed; the row opens it. */
    detail?: string
    action?: {label: string; onClick: () => void; disabled?: boolean}
}): ReactNode => {
    const [open, setOpen] = useState(false)
    const panelId = useId()
    const text = (
        <span
            title={words}
            className={cn("min-w-0 truncate", tone === "danger" && "text-destructive")}
        >
            {words}
        </span>
    )
    return (
        <div className="flex min-w-0 flex-1 flex-col text-label text-foreground">
            <div className="flex h-6 min-w-0 items-center gap-2">
                {detail ? (
                    <button
                        type="button"
                        aria-expanded={open}
                        aria-controls={panelId}
                        onClick={() => setOpen(!open)}
                        className="focus-ring flex h-6 min-w-0 cursor-pointer items-center gap-2 rounded-md border-0 bg-transparent p-0 text-left text-label text-foreground"
                    >
                        {text}
                        <CollapseCaret open={open} />
                    </button>
                ) : (
                    text
                )}
                {action ? (
                    <Button
                        variant="ghost"
                        size="xs"
                        className="-mr-1.5 ml-auto shrink-0"
                        disabled={action.disabled}
                        onClick={action.onClick}
                    >
                        {action.label}
                    </Button>
                ) : null}
            </div>
            {detail ? (
                <HeightCollapse open={open} dock>
                    <p
                        id={panelId}
                        className="m-0 break-words pb-1 text-body text-muted-foreground"
                    >
                        {detail}
                    </p>
                </HeightCollapse>
            ) : null}
        </div>
    )
}
