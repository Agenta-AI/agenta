import type {ComponentProps, ReactNode} from "react"

import {CollapseCaret} from "@agenta/ui/ui"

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
    <div {...props} className="ag-sb-heading">
        <button
            type="button"
            aria-expanded={open}
            onClick={onToggle}
            className="ag-sb-heading-main text-meta focus-ring"
        >
            <span className="min-w-0 truncate">{title}</span>
            <CollapseCaret open={open} className="text-inherit" />
        </button>
        {actions ? <span className="ag-sb-heading-actions">{actions}</span> : null}
    </div>
)
