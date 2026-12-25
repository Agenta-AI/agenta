import {useId, useState, type ReactNode} from "react"

import {CollapseCaret} from "../../primitives/collapse-caret"
import {HeightCollapse} from "../../primitives/height-collapse"
import {RowBadgeView, type RowBadge} from "../feedback/row-badge"

import {PART} from "./part-metrics"

export interface DisclosureProps {
    label: string
    badge?: RowBadge
    /** Controlled when given. */
    open?: boolean
    defaultOpen?: boolean
    onOpenChange?: (open: boolean) => void
    children: ReactNode
}

/** "Advanced": one line with a caret; what it holds opens under it and is built on first open. */
export function Disclosure({
    label,
    badge,
    open: openProp,
    defaultOpen = false,
    onOpenChange,
    children,
}: DisclosureProps) {
    const [inner, setInner] = useState(defaultOpen)
    const open = openProp ?? inner
    const panelId = useId()
    return (
        <div data-slot="disclosure" className="flex min-w-0 flex-col">
            <div className="flex min-w-0 items-center gap-1.5">
                <button
                    type="button"
                    aria-expanded={open}
                    aria-controls={panelId}
                    onClick={() => {
                        setInner(!open)
                        onOpenChange?.(!open)
                    }}
                    className={`-mx-1 flex min-w-0 cursor-pointer items-center gap-1 rounded-sm border-0 bg-transparent px-1 font-[inherit] hover:text-foreground focus-ring in-data-[part-size=phone]:min-h-11 ${PART.label}`}
                >
                    <CollapseCaret open={open} />
                    <span className="truncate">{label}</span>
                </button>
                {badge ? <RowBadgeView badge={badge} roomy /> : null}
            </div>
            <div id={panelId}>
                <HeightCollapse open={open} lazy fade contentClassName="pt-1.5">
                    {children}
                </HeightCollapse>
            </div>
        </div>
    )
}
