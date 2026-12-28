import {useRef, type ComponentProps, type ReactNode} from "react"

import {cn} from "@agenta/ui/ui"

import {GLIDE_ROW} from "./GlideArea"

/** The one-row choice of a menu: icons in a segmented control, for the theme. */
export const MenuSegments = <T extends string>({
    icon,
    label,
    value,
    options,
    onChange,
}: {
    icon: ReactNode
    label: string
    value: T
    options: readonly {value: T; label: string; icon: ReactNode}[]
    onChange: (value: T) => void
}) => {
    const group = useRef<HTMLSpanElement>(null)
    const onKeyDown: ComponentProps<"span">["onKeyDown"] = (event) => {
        const step = {ArrowRight: 1, ArrowLeft: -1}[event.key]
        if (!step) return
        event.preventDefault()
        event.stopPropagation()
        const at = options.findIndex((option) => option.value === value)
        const next = (at + step + options.length) % options.length
        onChange(options[next].value)
        group.current?.querySelectorAll<HTMLElement>("[role=radio]")[next]?.focus()
    }
    return (
        <div {...GLIDE_ROW} className="ag-sb-item cursor-default text-label">
            {icon}
            <span className="min-w-0 flex-1 truncate">{label}</span>
            <span
                ref={group}
                role="radiogroup"
                aria-label={label}
                onKeyDown={onKeyDown}
                className="flex gap-0.5 rounded-md bg-secondary p-0.5 [.ag-sb-sheet_&]:gap-2"
            >
                {options.map((option) => {
                    const checked = option.value === value
                    return (
                        <button
                            key={option.value}
                            type="button"
                            role="radio"
                            data-menu-item=""
                            aria-checked={checked}
                            aria-label={option.label}
                            title={option.label}
                            tabIndex={checked ? 0 : -1}
                            onClick={() => onChange(option.value)}
                            className={cn(
                                "ag-sb-tap flex h-5 w-6 cursor-pointer items-center justify-center rounded-sm border-0 bg-transparent p-0 text-muted-foreground hover:text-foreground focus-ring",
                                checked && "bg-popover text-foreground",
                            )}
                        >
                            {option.icon}
                        </button>
                    )
                })}
            </span>
        </div>
    )
}
