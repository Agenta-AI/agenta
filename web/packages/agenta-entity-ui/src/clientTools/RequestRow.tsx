import type {ReactNode} from "react"

import {Button} from "@agenta/ui/ui"

/** A request on the run's timeline: what it waits for or came to, and at most one action. */
export const RequestRow = ({
    words,
    tone = "default",
    action,
}: {
    words: string
    tone?: "default" | "muted" | "danger"
    action?: {label: string; onClick: () => void; disabled?: boolean}
}): ReactNode => {
    const color = {
        default: "text-foreground",
        muted: "text-muted-foreground",
        danger: "text-destructive",
    }[tone]
    return (
        <span className="flex min-w-0 flex-1 items-center gap-2 text-label">
            <span title={words} className={`min-w-0 truncate ${color}`}>
                {words}
            </span>
            {action ? (
                <Button
                    variant="ghost"
                    size="xs"
                    className="ml-auto shrink-0"
                    disabled={action.disabled}
                    onClick={action.onClick}
                >
                    {action.label}
                </Button>
            ) : null}
        </span>
    )
}
