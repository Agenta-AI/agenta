import type {ComponentProps, ReactNode} from "react"

import {CollapseCaret} from "@agenta/ui/ui"

import {ListActionSlot} from "./ListAction"

/** A heading that opens and closes the rows under it. Its controls are beside it, not in it. */
export const Heading = ({
    title,
    open,
    onToggle,
    actions,
    ...props
}: {
    title: string
    open: boolean
    onToggle: () => void
    actions?: ReactNode
} & Omit<ComponentProps<"div">, "title">) => (
    <div {...props} data-own-hover="" className="ag-sb-heading">
        <button
            type="button"
            aria-expanded={open}
            onClick={onToggle}
            className="ag-sb-heading-main text-meta outline-none"
        >
            <span className="min-w-0 truncate">{title}</span>
            <CollapseCaret open={open} />
        </button>
        <span className="ag-sb-heading-actions">
            <ListActionSlot />
            {actions}
        </span>
    </div>
)
