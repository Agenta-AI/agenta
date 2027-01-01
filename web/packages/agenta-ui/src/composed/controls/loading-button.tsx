import * as React from "react"

import {CircleNotchIcon} from "@phosphor-icons/react"

import {cn} from "../../foundation/utils/cn"
import {Button, inferIconSize, type ButtonProps} from "../../primitives/button"
import {SteadyTooltip} from "../feedback/simple-tooltip"

/**
 * A Button with a busy state that keeps its idle width and name: a little dimmed. The spinner
 * takes the place of the icon before the label, or stands over the hidden label when there is none. It blocks its own activation, so a busy submit cannot fire twice.
 */
export interface LoadingButtonProps extends Omit<ButtonProps, "asChild"> {
    loading?: boolean
    /** What runs ("Deleting"): it shows beside the spinner in place of the label. */
    loadingLabel?: string
    /** Off, and why: the button stays in the Tab order and its tooltip says this. */
    disabledReason?: string
    /** The tooltip while the button is on. */
    tooltip?: string
}

export function LoadingButton({
    loading = false,
    loadingLabel,
    disabledReason,
    tooltip,
    onClick,
    className,
    children,
    ...props
}: LoadingButtonProps) {
    const handleClick = (event: React.MouseEvent<HTMLButtonElement>) => {
        if (loading || disabledReason) {
            event.preventDefault()
            event.stopPropagation()
            return
        }
        onClick?.(event)
    }

    const [icon, ...label] = React.Children.toArray(children)
    const overIcon = React.isValidElement(icon) && label.some((part) => typeof part === "string")
    const spinner = (
        <span aria-hidden className="absolute inset-0 flex items-center justify-center">
            <CircleNotchIcon className="size-3.5 animate-spin" />
        </span>
    )
    const button = (
        <Button
            data-slot="loading-button"
            aria-busy={loading || undefined}
            aria-disabled={loading || Boolean(disabledReason) || undefined}
            onClick={handleClick}
            className={cn(
                loading && "pointer-events-none relative opacity-80",
                disabledReason && "opacity-50",
                className,
            )}
            {...props}
            size={props.size ?? (loading ? inferIconSize(children) : undefined)}
        >
            {!loading ? (
                children
            ) : loadingLabel ? (
                // An array: one fragment would take the size of an icon button.
                [
                    <CircleNotchIcon key="spinner" aria-hidden className="size-3.5 animate-spin" />,
                    loadingLabel,
                ]
            ) : overIcon ? (
                <span className="relative inline-flex">
                    <span className="inline-flex opacity-0">{icon}</span>
                    {spinner}
                </span>
            ) : (
                <span className="inline-flex items-center gap-[inherit] opacity-0">{children}</span>
            )}
            {/* Beside the first one: a button with one child takes the size of an icon button. */}
            {loading && !loadingLabel ? (overIcon ? label : spinner) : null}
        </Button>
    )
    return <SteadyTooltip title={disabledReason ?? tooltip}>{button}</SteadyTooltip>
}
