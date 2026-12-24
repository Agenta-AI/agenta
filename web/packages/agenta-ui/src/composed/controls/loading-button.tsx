import * as React from "react"

import {CircleNotchIcon} from "@phosphor-icons/react"

import {cn} from "../../foundation/utils/cn"
import {Button, inferIconSize, type ButtonProps} from "../../primitives/button"

/**
 * A Button with a busy state that keeps its idle width, colours and name: the spinner sits over
 * the hidden label. It blocks its own activation, so a busy submit cannot fire twice.
 */
export interface LoadingButtonProps extends Omit<ButtonProps, "asChild"> {
    loading?: boolean
}

export function LoadingButton({
    loading = false,
    onClick,
    className,
    children,
    ...props
}: LoadingButtonProps) {
    const handleClick = (event: React.MouseEvent<HTMLButtonElement>) => {
        if (loading) {
            event.preventDefault()
            event.stopPropagation()
            return
        }
        onClick?.(event)
    }

    return (
        <Button
            data-slot="loading-button"
            aria-busy={loading || undefined}
            aria-disabled={loading || undefined}
            onClick={handleClick}
            className={cn(loading && "pointer-events-none relative", className)}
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
}
