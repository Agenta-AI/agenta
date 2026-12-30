import type {MouseEvent, ReactNode} from "react"

import {cn} from "@agenta/ui/ui"
import Link from "next/link"

/** A click the browser sends to another tab or window. */
export const isModifiedClick = (event: MouseEvent) =>
    event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey

export interface RowLinkProps {
    link?: string
    prefetch?: boolean
    onClick?: (event: MouseEvent) => void
    current?: boolean
    label?: string
    /** The row opens and closes the rows under it. */
    expanded?: boolean
    className?: string
    children: ReactNode
}

/** The whole row as one control: a link where it has one, else a button. */
export const RowLink = ({
    link,
    prefetch,
    onClick,
    current,
    label,
    expanded,
    className,
    children,
}: RowLinkProps) => {
    const shared = {
        className: cn("ag-sb-row-main text-body focus-ring", className),
        "aria-current": current ? ("page" as const) : undefined,
        "aria-label": label,
    }
    if (!link)
        return (
            <button type="button" {...shared} aria-expanded={expanded} onClick={onClick}>
                {children}
            </button>
        )
    const external = link.startsWith("http")
    return (
        <Link
            {...shared}
            href={link}
            prefetch={prefetch}
            draggable={false}
            target={external ? "_blank" : undefined}
            rel={external ? "noopener noreferrer" : undefined}
            onClick={(event) => {
                // The extra work of a click belongs to this tab.
                if (!isModifiedClick(event)) onClick?.(event)
            }}
        >
            {children}
        </Link>
    )
}
