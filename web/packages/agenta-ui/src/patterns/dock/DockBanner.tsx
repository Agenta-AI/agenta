import type {ReactNode} from "react"

import {Info, WarningCircle} from "@phosphor-icons/react"

import {cn} from "../../foundation/utils/cn"
import {LIFT} from "../../foundation/utils/lift"
import {WarningIcon} from "../../icons"

export type DockBannerTone = "error" | "warning" | "info"

const TONE: Record<DockBannerTone, string> = {
    error: "bg-destructive/10 text-destructive",
    warning: "bg-warning/10 text-foreground",
    info: "bg-secondary text-foreground",
}

const ICON: Record<DockBannerTone, ReactNode> = {
    error: <WarningCircle aria-hidden className="size-3.5 shrink-0" />,
    warning: <WarningIcon aria-hidden className="size-3.5 shrink-0 text-warning" />,
    info: <Info aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />,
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
        data-dock-banner
        className={cn(
            "flex flex-wrap items-center gap-x-1.5 gap-y-1 rounded-lg py-1 pl-2 pr-1 text-meta",
            TONE[tone],
            className,
        )}
    >
        {ICON[tone]}
        <span
            className={cn(
                "min-w-0 flex-1 py-1 [text-wrap:pretty]",
                LIFT.meta,
                // Two lines on a phone; the actions then stand on a line of their own.
                (tone !== "info" || actions) && "in-data-[phone-scale]:[translate:0_-0.2px]",
                actions && "in-data-[phone-scale]:basis-[calc(100%-24px)]",
            )}
        >
            {children}
        </span>
        {actions ? (
            <span className="flex shrink-0 items-center gap-1 in-data-[phone-scale]:ml-3.5">
                {actions}
            </span>
        ) : null}
    </div>
)
