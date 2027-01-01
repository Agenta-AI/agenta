import {useId, type ReactNode} from "react"

import {HeightCollapse} from "@agenta/ui/layout"
import {cn, LIFT} from "@agenta/ui/styles"
import {CollapseCaret} from "@agenta/ui/ui"

export type DotState = "done" | "running" | "waiting"

/** A step's dot on the line. */
export const StepDot = ({state = "done"}: {state?: DotState}) => (
    <span aria-hidden className="ag-tl-dot" data-state={state} />
)

export interface TimelineStepProps {
    /** A bare 16px icon, or an app's own logo. */
    icon: ReactNode
    words: ReactNode
    /** The words bring their own action and take the whole row. */
    wide?: boolean
    dot?: DotState
    tone?: "default" | "danger"
    /** The time or the result, at the right. */
    end?: ReactNode
    /** The row opens its details. */
    toggle?: {open: boolean; onToggle: () => void}
    /** Between the row and its details: the files a step wrote. */
    chips?: ReactNode
    /** What the open row shows. Mounted from the first open on. */
    children?: ReactNode
}

const ROW =
    "group/step focus-ring-inset -ml-1.5 flex h-6 min-w-0 items-center gap-2 rounded-md border-0 bg-transparent px-1.5 text-left text-label text-foreground"

/** One 24px step: a dot on the line, an icon, the words. */
export const TimelineStep = ({
    icon,
    words,
    wide = false,
    dot = "done",
    tone = "default",
    end,
    toggle,
    chips,
    children,
}: TimelineStepProps) => {
    const panelId = useId()
    const open = toggle?.open ?? false
    const row = (
        <>
            <span
                aria-hidden
                className={cn(
                    wide && "mt-1",
                    "flex size-4 shrink-0 items-center justify-center text-muted-foreground transition-colors duration-[var(--duration-fast)] [&_svg]:size-4",
                    "in-data-[phone-scale]:size-4.5 in-data-[phone-scale]:[&_svg]:size-4.5",
                    toggle && "group-hover/step:text-foreground",
                )}
            >
                {icon}
            </span>
            <span
                // The words are nodes, and a cut sentence is read whole on hover.
                onPointerEnter={({currentTarget}) => {
                    currentTarget.title = currentTarget.textContent ?? ""
                }}
                className={cn(
                    "min-w-0",
                    wide ? "flex flex-1" : cn("truncate", LIFT.label),
                    dot === "running" && "ag-tl-sweep",
                    tone === "danger" && "text-destructive",
                )}
            >
                {words}
            </span>
            {toggle ? <CollapseCaret open={open} /> : null}
        </>
    )
    return (
        <>
            <StepDot state={dot} />
            <div className="flex min-h-6 min-w-0 items-center gap-2">
                {toggle ? (
                    <button
                        type="button"
                        aria-expanded={open}
                        aria-controls={panelId}
                        onClick={toggle.onToggle}
                        className={cn(ROW, "cursor-pointer")}
                    >
                        {row}
                    </button>
                ) : (
                    <div className={cn(ROW, wide && "h-auto flex-1 items-start")}>{row}</div>
                )}
                {end ? (
                    <span
                        className={cn(
                            "ag-fade-in ml-auto flex shrink-0 items-center pl-2 text-meta tabular-nums text-muted-foreground",
                            LIFT.meta,
                        )}
                    >
                        {end}
                    </span>
                ) : null}
            </div>
            {chips}
            {toggle ? (
                <div id={panelId}>
                    {/* A payload is formatted only once opened. */}
                    <HeightCollapse open={open} fold lazy>
                        <div className="ml-6 flex min-w-0 flex-col gap-1 pb-1 pt-1">{children}</div>
                    </HeightCollapse>
                </div>
            ) : null}
        </>
    )
}
