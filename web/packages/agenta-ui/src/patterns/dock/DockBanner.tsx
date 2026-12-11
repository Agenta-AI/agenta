import type {ReactNode} from "react"

import {cn} from "../../foundation/utils/cn"

export type DockBannerTone = "error" | "warning" | "info"

const TONE: Record<DockBannerTone, string> = {
    error: "bg-destructive/10 text-foreground",
    warning: "bg-warning/10 text-foreground",
    info: "bg-secondary text-foreground",
}

/**
 * A dock's banner: under the body, right above the footer, on the content line. Only for a
 * failure the user must act on, or an info line with its own actions. It says the cause, never
 * repeats the footer action and has no ×.
 */
export const DockBanner = ({
    tone,
    children,
    actions,
    className,
}: {
    tone: DockBannerTone
    children: ReactNode
    /** Small ghost buttons at the right end (one per line on a phone). */
    actions?: ReactNode
    className?: string
}) => (
    <div
        role={tone === "error" ? "alert" : "status"}
        className={cn(
            "flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg px-3 py-2 text-meta",
            TONE[tone],
            className,
        )}
    >
        <span className="min-w-0 flex-1 [text-wrap:pretty]">{children}</span>
        {actions ? <span className="flex shrink-0 items-center gap-1">{actions}</span> : null}
    </div>
)
