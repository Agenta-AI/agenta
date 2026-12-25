import {useState, type ReactNode} from "react"

import {InfoIcon, LockSimpleIcon, WarningCircleIcon, WarningIcon} from "@phosphor-icons/react"

import {cn} from "../../foundation/utils/cn"
import {CollapseCaret} from "../../primitives/collapse-caret"
import {HeightCollapse} from "../../primitives/height-collapse"
import {LoadingButton} from "../controls/loading-button"

export type BannerTone = "neutral" | "info" | "warning" | "destructive"

export interface BannerAction {
    label: string
    onSelect: () => void
    busy?: boolean
}

export interface BannerProps {
    tone: BannerTone
    /** Default by tone; "neutral" is a lock. */
    icon?: ReactNode
    children: ReactNode
    /** One ghost action, or two for a question. */
    actions?: readonly [BannerAction] | readonly [BannerAction, BannerAction]
    /** A long raw text under the line (a server's response), behind a caret at the line's end. */
    details?: {showLabel: string; hideLabel: string; text: string; open?: boolean}
}

const TONE: Record<BannerTone, {box: string; icon: string; glyph: ReactNode}> = {
    neutral: {box: "bg-muted", icon: "text-muted-foreground", glyph: <LockSimpleIcon />},
    info: {box: "bg-info/8", icon: "text-info", glyph: <InfoIcon />},
    warning: {box: "bg-warning/9", icon: "text-warning", glyph: <WarningIcon />},
    destructive: {
        box: "bg-destructive/8",
        icon: "text-destructive",
        glyph: <WarningCircleIcon />,
    },
}

/** A tinted line in the pane: an icon, one or two lines, and ghost actions at the end. */
export function Banner({tone, icon, children, actions, details}: BannerProps) {
    const [open, setOpen] = useState(details?.open ?? false)
    const look = TONE[tone]
    const detailsLabel = open ? details?.hideLabel : details?.showLabel
    return (
        <div
            data-slot="banner"
            data-tone={tone}
            role={tone === "destructive" ? "alert" : "status"}
            className={cn(
                "flex min-w-0 flex-col justify-center rounded-lg py-2 pl-2.5 pr-2 min-h-10",
                look.box,
            )}
        >
            <div className="flex min-w-0 flex-wrap items-start gap-x-2 gap-y-1">
                <div className="flex min-w-0 flex-1 basis-46 items-start gap-2">
                    <span
                        aria-hidden
                        className={cn("flex h-5 shrink-0 items-center [&_svg]:size-4", look.icon)}
                    >
                        {icon ?? look.glyph}
                    </span>
                    <div className="min-w-0 flex-1 text-label font-normal leading-5 text-foreground">
                        {children}
                    </div>
                </div>
                {actions ? (
                    <span className="-my-0.5 -mr-0.5 ml-auto flex shrink-0 items-center gap-1 in-data-[part-size=phone]:-my-2">
                        {actions.map((action) => (
                            <LoadingButton
                                key={action.label}
                                variant="ghost"
                                size="xs"
                                loading={action.busy}
                                onClick={action.onSelect}
                            >
                                {action.label}
                            </LoadingButton>
                        ))}
                    </span>
                ) : null}
                {details ? (
                    <LoadingButton
                        variant="ghost"
                        size="icon-compact"
                        className="-my-0.5 size-control-xs shrink-0"
                        aria-expanded={open}
                        aria-label={detailsLabel}
                        tooltip={detailsLabel}
                        onClick={() => setOpen((prev) => !prev)}
                    >
                        <CollapseCaret open={open} />
                    </LoadingButton>
                ) : null}
            </div>
            {details ? (
                <HeightCollapse open={open} lazy fade>
                    <pre className="m-0 mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-md bg-background p-2 font-mono text-code-sm font-normal text-foreground">
                        {details.text}
                    </pre>
                </HeightCollapse>
            ) : null}
        </div>
    )
}
