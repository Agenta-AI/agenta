import {useRef, type KeyboardEvent, type ReactNode} from "react"

import {cn} from "../../foundation/utils/cn"
import {LIFT} from "../../foundation/utils/lift"
import {Tooltip, TooltipContent, TooltipTrigger} from "../../primitives/tooltip"

export interface IconSegmentOption<V extends string> {
    value: V
    icon: ReactNode
    /** Printed after the icon; an icon-only option names itself through `tooltip`. */
    label?: string
    tooltip: string
}

/**
 * A small segment in a dock header: 24px tall on the secondary fill, the picked option on the
 * background. A radio group: the arrow keys move between options, Space or Enter picks, a click
 * picks. Each option has a tooltip (none on touch, where tooltips do not open).
 */
export function IconSegment<V extends string>({
    value,
    options,
    onChange,
    label,
    disabled = false,
    className,
}: {
    value: V
    options: IconSegmentOption<V>[]
    onChange: (value: V) => void
    /** The group's accessible name. */
    label: string
    disabled?: boolean
    className?: string
}) {
    const refs = useRef<(HTMLButtonElement | null)[]>([])
    const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
        const step =
            event.key === "ArrowRight" || event.key === "ArrowDown"
                ? 1
                : event.key === "ArrowLeft" || event.key === "ArrowUp"
                  ? -1
                  : 0
        if (step === 0) return
        event.preventDefault()
        refs.current[(index + step + options.length) % options.length]?.focus()
    }
    const checkedIndex = Math.max(
        0,
        options.findIndex((option) => option.value === value),
    )
    return (
        <div
            role="radiogroup"
            aria-label={label}
            aria-disabled={disabled || undefined}
            className={cn(
                "inline-flex h-6 shrink-0 items-center gap-0.5 rounded-md bg-secondary p-0.5",
                disabled && "opacity-50",
                className,
            )}
        >
            {options.map((option, index) => {
                const checked = option.value === value
                return (
                    <Tooltip key={option.value}>
                        <TooltipTrigger asChild>
                            <button
                                ref={(node) => {
                                    refs.current[index] = node
                                }}
                                type="button"
                                role="radio"
                                aria-checked={checked}
                                aria-label={option.label ? undefined : option.tooltip}
                                disabled={disabled}
                                tabIndex={index === checkedIndex ? 0 : -1}
                                onClick={() => onChange(option.value)}
                                onKeyDown={(event) => onKeyDown(event, index)}
                                className={cn(
                                    "box-border inline-flex h-5 min-w-6 cursor-pointer items-center justify-center gap-1 rounded-sm border-0 font-[inherit] focus-ring",
                                    option.label
                                        ? "px-1.5 text-meta font-medium [&_svg]:size-3"
                                        : "px-1 text-caption [&_svg]:size-3.5",
                                    "transition-colors duration-fast ease-out motion-reduce:transition-none",
                                    checked
                                        ? "bg-background text-foreground"
                                        : "bg-transparent text-muted-foreground hover:text-foreground",
                                )}
                            >
                                {option.icon}
                                {option.label ? (
                                    <span className={LIFT.meta}>{option.label}</span>
                                ) : null}
                            </button>
                        </TooltipTrigger>
                        <TooltipContent>{option.tooltip}</TooltipContent>
                    </Tooltip>
                )
            })}
        </div>
    )
}
