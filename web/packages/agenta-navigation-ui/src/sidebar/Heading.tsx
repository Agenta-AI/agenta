import type {ComponentProps, ReactNode} from "react"

import type {SessionMark} from "@agenta/navigation/sidebar"
import {cn, CollapseCaret} from "@agenta/ui/ui"

import {SessionMarkIcon, useSessionMarkText} from "./SessionMarkIcon"

/** A heading that opens and closes the rows under it. Its controls are beside it, not in it. */
export const Heading = ({
    title,
    icon,
    mark,
    open,
    onToggle,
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
    actions?: ReactNode
} & Omit<ComponentProps<"div">, "title">) => {
    const markText = useSessionMarkText()
    const inside = open ? null : mark
    return (
        <div {...props} data-own-hover="" className="ag-sb-heading">
            <button
                type="button"
                aria-expanded={open}
                onClick={onToggle}
                className={cn("ag-sb-heading-main outline-none", icon ? "text-body" : "text-meta")}
            >
                {icon ? <span className="ag-sb-heading-icon">{icon}</span> : null}
                <span className="min-w-0 truncate">{title}</span>
                <CollapseCaret open={open} />
                {inside ? <span className="sr-only">{markText(inside)}</span> : null}
            </button>
            {inside ? <SessionMarkIcon mark={inside} /> : null}
            <span className="ag-sb-heading-actions">{actions}</span>
        </div>
    )
}
