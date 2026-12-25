import * as React from "react"

import {CircleNotchIcon} from "@phosphor-icons/react"

import {cn} from "../../foundation/utils/cn"
import {Button, inferIconSize, type ButtonProps} from "../../primitives/button"
import {SteadyTooltip} from "../feedback/simple-tooltip"

/**
 * A Button with a busy state that keeps its idle width, colours and name: the spinner sits over
 * the hidden label. It blocks its own activation, so a busy submit cannot fire twice.
 */
export interface LoadingButtonProps extends Omit<ButtonProps, "asChild"> {
    loading?: boolean
    /** Off, and why: the button stays in the Tab order and its tooltip says this. */
    disabledReason?: string
    /** The tooltip while the button is on. */
    tooltip?: string
}

export function LoadingButton({
    loading = false,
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

    const button = (
        <Button
            data-slot="loading-button"
            aria-busy={loading || undefined}
            aria-disabled={loading || Boolean(disabledReason) || undefined}
            onClick={handleClick}
            className={cn(
                loading && "pointer-events-none relative",
                disabledReason && "opacity-50",
                className,
            )}
            {...props}
            size={props.size ?? (loading ? inferIconSize(children) : undefined)}
        >
            {loading ? (
                <span className="inline-flex items-center gap-[inherit] opacity-0">{children}</span>
            ) : (
                children
            )}
            {loading ? (
                <span aria-hidden className="absolute inset-0 flex items-center justify-center">
                    <CircleNotchIcon className="animate-spin" />
                </span>
            ) : null}
        </Button>
    )
    return <SteadyTooltip title={disabledReason ?? tooltip}>{button}</SteadyTooltip>
}
