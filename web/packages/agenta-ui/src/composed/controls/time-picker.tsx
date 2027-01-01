/**
 * TimePicker
 *
 * A time-of-day control built from the same primitives as {@link DatePicker} — a Popover behind a
 * button trigger, holding scrollable hour and minute columns. Deliberately NOT a native
 * `<input type="time">`: the native control renders per-locale chrome (12-hour "AM/PM" in some
 * locales, 24-hour in others), can't be themed, and doesn't match the Calendar it sits beside.
 *
 * Values are `"HH:mm"` strings in 24-hour form — what cron and the schedule builder speak —
 * regardless of how the surrounding locale would have displayed a native field.
 *
 * The picks are a draft while the panel is open: closing it, or Enter, sets the time; Escape drops it.
 *
 * @example
 * ```tsx
 * <TimePicker value="09:30" onChange={setTime} step={300} />
 * ```
 */
import * as React from "react"

import {useT} from "@agenta/i18n"
import uiControlsCatalog from "@agenta/i18n/catalogs/ui.controls"
import {Clock} from "@phosphor-icons/react"

import {cn} from "../../foundation/utils/cn"
import {Button} from "../../primitives/button"
import {GlideList} from "../../primitives/menu-glide"
import {Popover, PopoverContent, PopoverTrigger} from "../../primitives/popover"

export interface TimePickerProps {
    /** `"HH:mm"`, 24-hour. Empty string or undefined means unset. */
    value?: string
    /** Once per opening, with both halves. */
    onChange?: (value: string) => void
    placeholder?: string
    disabled?: boolean
    /**
     * Minute granularity in SECONDS, matching the native `step` this replaces — 300 gives
     * 5-minute increments. @default 60
     */
    step?: number
    className?: string
    id?: string
    "aria-label"?: string
    "aria-labelledby"?: string
}

const pad2 = (n: number) => String(n).padStart(2, "0")

interface Time {
    hour: number
    minute: number
}

const format = ({hour, minute}: Time) => `${pad2(hour)}:${pad2(minute)}`

function parse(value?: string): Time | null {
    const m = /^(\d{1,2}):(\d{2})$/.exec(value ?? "")
    if (!m) return null
    const hour = Number(m[1])
    const minute = Number(m[2])
    if (hour > 23 || minute > 59) return null
    return {hour, minute}
}

/** One scrollable column; the selected row is scrolled into view whenever the panel opens. */
function Column({
    label,
    options,
    selected,
    onPick,
    onEnter,
}: {
    label: string
    options: number[]
    selected: number | null
    onPick: (value: number) => void
    /** Picks the row and is done. */
    onEnter: (value: number) => void
}) {
    const labelId = React.useId()
    const ref = React.useRef<HTMLDivElement>(null)
    React.useEffect(() => {
        ref.current?.querySelector("[aria-pressed=true]")?.scrollIntoView({block: "center"})
    }, [])

    return (
        <div className="flex min-w-0 flex-col">
            <span id={labelId} className="px-2 pb-1 text-meta font-medium text-muted-foreground">
                {label}
            </span>
            <GlideList
                ref={ref}
                role="group"
                aria-labelledby={labelId}
                // A modal host's scroll lock swallows wheel events on portaled content; apply
                // the delta ourselves so the column still scrolls.
                onWheel={(e) => {
                    const el = e.currentTarget
                    if (el.scrollHeight <= el.clientHeight) return
                    el.scrollTop += e.deltaY
                    e.stopPropagation()
                }}
                className="flex max-h-[188px] flex-col gap-0.5 overflow-y-auto px-1"
            >
                {options.map((option) => {
                    const active = option === selected
                    return (
                        <button
                            key={option}
                            type="button"
                            aria-pressed={active}
                            onClick={() => onPick(option)}
                            onKeyDown={(event) => {
                                if (event.key !== "Enter") return
                                event.preventDefault()
                                onEnter(option)
                            }}
                            className={cn(
                                "ag-menu-row relative shrink-0 rounded-sm border-0 px-3 py-1 text-center text-label tabular-nums",
                                active
                                    ? "bg-primary text-primary-foreground"
                                    : "bg-transparent text-muted-foreground",
                            )}
                        >
                            {pad2(option)}
                        </button>
                    )
                })}
            </GlideList>
        </div>
    )
}

function TimePicker({
    value,
    onChange,
    placeholder = "--:--",
    disabled,
    step = 60,
    className,
    id,
    "aria-label": ariaLabel,
    "aria-labelledby": ariaLabelledby,
}: TimePickerProps) {
    const t = useT(uiControlsCatalog)
    const [open, setOpen] = React.useState(false)
    const [draft, setDraft] = React.useState<Time | null>(null)
    const current = parse(value)
    const shown = draft ?? current

    const minuteStep = Math.max(1, Math.round(step / 60))
    const hours = React.useMemo(() => Array.from({length: 24}, (_, i) => i), [])
    const minutes = React.useMemo(() => {
        const out: number[] = []
        for (let m = 0; m < 60; m += minuteStep) out.push(m)
        // A stored value off the step grid stays selectable rather than snapping to a neighbour.
        if (current && !out.includes(current.minute)) out.push(current.minute)
        return out.sort((a, b) => a - b)
    }, [minuteStep, current?.minute])

    // Editing one column keeps the other; the untouched half defaults to :00 / 00: when unset.
    const withHalf = (half: Partial<Time>): Time => ({
        hour: shown?.hour ?? 0,
        minute: shown?.minute ?? 0,
        ...half,
    })
    const close = (picked: Time | null) => {
        setOpen(false)
        setDraft(null)
        if (picked && (!current || format(picked) !== format(current))) onChange?.(format(picked))
    }

    return (
        <Popover open={open} onOpenChange={(next) => (next ? setOpen(true) : close(draft))}>
            <PopoverTrigger asChild>
                <Button
                    id={id}
                    type="button"
                    variant="outline"
                    data-field=""
                    disabled={disabled}
                    // No placeholder fallback: aria-label outranks an associated <label>, so
                    // "--:--" would replace a Form.Item's real label.
                    aria-label={ariaLabelledby ? undefined : ariaLabel}
                    aria-labelledby={ariaLabelledby}
                    className={cn("justify-between font-normal", className)}
                >
                    <span className={cn("tabular-nums", !shown && "text-muted-foreground")}>
                        {shown ? format(shown) : placeholder}
                    </span>
                    <Clock size={14} className="text-muted-foreground" />
                </Button>
            </PopoverTrigger>
            <PopoverContent
                align="start"
                className="w-auto p-2"
                onEscapeKeyDown={(event) => {
                    event.preventDefault()
                    close(null)
                }}
            >
                <div className="flex gap-1">
                    <Column
                        label={t("ui.controls.hour")}
                        options={hours}
                        selected={shown?.hour ?? null}
                        onPick={(hour) => setDraft(withHalf({hour}))}
                        onEnter={(hour) => close(withHalf({hour}))}
                    />
                    <span className="my-1 w-px shrink-0 bg-border-muted" />
                    <Column
                        label={t("ui.controls.minute")}
                        options={minutes}
                        selected={shown?.minute ?? null}
                        onPick={(minute) => setDraft(withHalf({minute}))}
                        onEnter={(minute) => close(withHalf({minute}))}
                    />
                </div>
            </PopoverContent>
        </Popover>
    )
}

export {TimePicker}
