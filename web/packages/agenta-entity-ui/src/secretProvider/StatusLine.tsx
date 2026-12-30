import type {ReactNode} from "react"

import {Button, cn, Spinner} from "@agenta/ui/ui"
import {CheckCircle, Clock, Info, WarningCircle} from "@phosphor-icons/react"

export type StatusLineTone = "progress" | "success" | "neutral" | "warning" | "error" | "time"

const TONE: Record<StatusLineTone, {icon: ReactNode; className: string}> = {
    progress: {icon: <Spinner size="small" />, className: "text-muted-foreground"},
    success: {icon: <CheckCircle aria-hidden />, className: "text-success"},
    neutral: {icon: <Info aria-hidden />, className: "text-muted-foreground"},
    warning: {icon: <WarningCircle aria-hidden />, className: "text-warning"},
    error: {icon: <WarningCircle aria-hidden />, className: "text-destructive"},
    time: {icon: <Clock aria-hidden />, className: "text-muted-foreground"},
}

/** One line under a field or a list: what happened, and one link that acts on it. */
export const StatusLine = ({
    tone,
    children,
    action,
    textId,
}: {
    tone: StatusLineTone
    children: ReactNode
    action?: {label: string; onSelect: () => void}
    /** For the `aria-describedby` of the field the line explains. */
    textId?: string
}) => (
    <div
        role={tone === "error" ? "alert" : "status"}
        className="flex min-w-0 items-start gap-1.5 text-meta font-normal text-foreground"
    >
        <span
            className={cn("flex h-4 shrink-0 items-center [&_svg]:size-3.5", TONE[tone].className)}
        >
            {TONE[tone].icon}
        </span>
        <span className="min-w-0">
            <span id={textId}>{children}</span>
            {action ? (
                <>
                    {" "}
                    <Button
                        type="button"
                        variant="link"
                        size="sm"
                        className="inline h-auto px-0 text-meta font-normal text-foreground underline underline-offset-2"
                        onClick={action.onSelect}
                    >
                        {action.label}
                    </Button>
                </>
            ) : null}
        </span>
    </div>
)
