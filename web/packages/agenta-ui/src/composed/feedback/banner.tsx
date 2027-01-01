import {useState, type ReactNode} from "react"

import {InfoIcon, LockSimpleIcon, WarningCircleIcon} from "@phosphor-icons/react"

import {cn} from "../../foundation/utils/cn"
import {LIFT} from "../../foundation/utils/lift"
import {CaretDownIcon, WarningIcon} from "../../icons/centred-icons"
import {HeightCollapse} from "../../primitives/height-collapse"
import {LoadingButton} from "../controls/loading-button"

export type BannerTone = "neutral" | "info" | "warning" | "destructive"

export interface BannerAction {
    label: string
    onSelect: () => void
    busy?: boolean
    /** Beside the spinner while it runs ("Retrying"). */
    busyLabel?: string
}

export interface BannerProps {
    tone: BannerTone
    /** Default by tone; "neutral" is a lock. */
    icon?: ReactNode
    children: ReactNode
    /** One ghost action, or two for a question. */
    actions?: readonly [BannerAction] | readonly [BannerAction, BannerAction]
    /** A long raw text (a server's response) in the same box under a line, behind a caret. */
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
                <div
                    className={cn(
                        "flex min-w-0 flex-1 basis-46 items-start gap-2",
                        // The first line is centred on the button beside it.
                        details && "py-0.5",
                        actions && "py-0.5 in-data-[part-size=phone]:py-1",
                    )}
                >
                    <span
                        aria-hidden
                        data-slot="banner-icon"
                        className={cn("flex h-5 shrink-0 items-center [&_svg]:size-4", look.icon)}
                    >
                        {icon ?? look.glyph}
                    </span>
                    <div
                        data-slot="banner-text"
                        className={cn(
                            "min-w-0 flex-1 text-detail leading-5 text-foreground",
                            LIFT.detail,
                        )}
                    >
                        {children}
                    </div>
                </div>
                {actions ? (
                    <span
                        data-slot="banner-actions"
                        className="-my-0.5 -mr-1 ml-auto flex shrink-0 items-center gap-1 in-data-[part-size=phone]:-my-2"
                    >
                        {actions.map((action) => (
                            <LoadingButton
                                key={action.label}
                                variant="ghost"
                                size="sm"
                                loading={action.busy}
                                loadingLabel={action.busyLabel}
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
                        <CaretDownIcon
                            className={cn("size-3.5 text-muted-foreground", open && "rotate-180")}
                        />
                    </LoadingButton>
                ) : null}
            </div>
            {details ? (
                <div className="-mb-2 -ml-2.5 -mr-2">
                    <HeightCollapse open={open} lazy fade contentClassName="pt-2">
                        <pre className="m-0 max-h-40 overflow-auto whitespace-pre-wrap break-words border-0 border-t border-solid border-border px-3 py-2.5 font-mono text-body-sm text-foreground">
                            {details.text}
                        </pre>
                    </HeightCollapse>
                </div>
            ) : null}
        </div>
    )
}
