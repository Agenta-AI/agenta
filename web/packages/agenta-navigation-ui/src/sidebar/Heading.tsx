import type {ComponentProps, ReactNode} from "react"

import type {SessionMark} from "@agenta/navigation/sidebar"
import {cn, CollapseCaret} from "@agenta/ui/ui"

import {SessionMarkIcon, useSessionMarkText} from "./SessionMarkIcon"
import {useSidebarView} from "./view"

/** A heading that opens and closes the rows under it. Its controls are beside it, not in it. */
export const Heading = ({
    title,
    icon,
    mark,
    open,
    onToggle,
    enter,
    actions,
    ...props
}: {
    title: string
    /** With an icon the heading is in the text size of a page row, else in a smaller one. */
    icon?: ReactNode
    /** What is inside: it shows while the heading is closed and its controls do not show. */
    mark?: SessionMark | null
    open: boolean
    onToggle: () => void
    /** On a phone the name opens what it names, and only the caret opens and closes the rows. */
    enter?: {label: string; onClick: () => void}
    actions?: ReactNode
} & Omit<ComponentProps<"div">, "title">) => {
    const markText = useSessionMarkText()
    const inside = open ? null : mark
    const split = useSidebarView().surface === "phone" ? enter : undefined
    const name = (
        <>
            {icon ? <span className="ag-sb-heading-icon">{icon}</span> : null}
            <span className="min-w-0 truncate">{title}</span>
        </>
    )
    const state = (
        <>
            <CollapseCaret open={open} />
            {inside ? <span className="sr-only">{markText(inside)}</span> : null}
        </>
    )
    const className = cn("ag-sb-heading-main outline-none", icon ? "text-body" : "text-meta")
    return (
        <div
            {...props}
            data-own-hover=""
            data-icon={icon ? "" : undefined}
            className="ag-sb-heading"
        >
            {split ? (
                <>
                    <button
                        type="button"
                        aria-label={split.label}
                        onClick={split.onClick}
                        className={className}
                    >
                        {name}
                    </button>
                    <button
                        type="button"
                        aria-label={title}
                        aria-expanded={open}
                        onClick={onToggle}
                        className="ag-sb-heading-caret focus-ring"
                    >
                        {state}
                    </button>
                </>
            ) : (
                <button type="button" aria-expanded={open} onClick={onToggle} className={className}>
                    {name}
                    {state}
                </button>
            )}
            {inside ? <SessionMarkIcon mark={inside} /> : null}
            <span className="ag-sb-heading-actions">{actions}</span>
        </div>
    )
}
