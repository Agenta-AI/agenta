/** Two or more choices side by side, each a label and a short note: a Segmented whose choices need a word of explanation. */
import {useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode} from "react"

import {cn} from "../../foundation/utils/cn"
import {SimpleTooltip} from "../feedback/simple-tooltip"

export interface ChoiceSwitchOption<Value extends string> {
    value: Value
    label: string
    /** One short sentence under the label. */
    note?: string
    /** Shown but not choosable (for example, not on this plan); arrow keys skip it. */
    disabled?: boolean
    /** Why the choice is off, as its tooltip. */
    disabledReason?: string
    /** A 14px icon before the label. */
    icon?: ReactNode
}

export interface ChoiceSwitchProps<Value extends string> {
    /** Null: nothing is chosen yet. */
    value: Value | null
    choices: ChoiceSwitchOption<Value>[]
    onChange: (next: Value) => void
    /** Names the group for assistive tech. */
    "aria-label": string
    disabled?: boolean
    /** A change is being written: 60%, and no input until it lands. */
    saving?: boolean
    /** "auto" puts the choices one under the other below 360px of the switch's own width. */
    stacked?: "never" | "auto" | "always"
    className?: string
}

export function ChoiceSwitch<Value extends string>({
    value,
    choices,
    onChange,
    "aria-label": ariaLabel,
    disabled: disabledProp,
    saving = false,
    stacked = "never",
    className,
}: ChoiceSwitchProps<Value>) {
    const disabled = disabledProp || saving
    const off = (choice: ChoiceSwitchOption<Value>) =>
        Boolean(choice.disabled || choice.disabledReason)
    const labelsOnly = !choices.some((choice) => choice.note)
    const refs = useRef<(HTMLButtonElement | null)[]>([])
    const trackRef = useRef<HTMLDivElement>(null)
    const selectedIndex =
        value === null
            ? -1
            : Math.max(
                  0,
                  choices.findIndex((choice) => choice.value === value),
              )
    /** The choice that Tab reaches, and that the arrow keys start from. */
    const tabStop =
        selectedIndex === -1
            ? Math.max(
                  0,
                  choices.findIndex((choice) => !off(choice)),
              )
            : selectedIndex
    // One thumb under the selected choice that slides to the next one, as in the kit Segmented.
    const [thumb, setThumb] = useState<{
        left: number
        top: number
        width: number
        height: number
    } | null>(null)
    const [ready, setReady] = useState(false)
    useLayoutEffect(() => {
        const measure = () => {
            const node = refs.current[selectedIndex]
            if (!node) {
                setThumb(null)
                return
            }
            setThumb({
                left: node.offsetLeft,
                top: node.offsetTop,
                width: node.offsetWidth,
                height: node.offsetHeight,
            })
        }
        measure()
        const track = trackRef.current
        if (!track || typeof ResizeObserver === "undefined") return
        const observer = new ResizeObserver(measure)
        observer.observe(track)
        return () => observer.disconnect()
    }, [selectedIndex, choices.length, stacked])
    useLayoutEffect(() => {
        if (thumb && !ready) requestAnimationFrame(() => setReady(true))
    }, [thumb, ready])

    // Arrow keys move the choice and the focus together.
    const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        if (disabled) return
        const step =
            event.key === "ArrowRight" || event.key === "ArrowDown"
                ? 1
                : event.key === "ArrowLeft" || event.key === "ArrowUp"
                  ? -1
                  : 0
        if (!step) return
        event.preventDefault()
        let next = tabStop
        let tries = 0
        while (tries < choices.length) {
            next = (next + step + choices.length) % choices.length
            if (!off(choices[next])) break
            tries++
        }
        if (off(choices[next])) return
        onChange(choices[next].value)
        refs.current[next]?.focus()
    }

    const track = (
        <div
            ref={trackRef}
            role="radiogroup"
            aria-label={ariaLabel}
            aria-disabled={disabled || undefined}
            aria-busy={saving || undefined}
            onKeyDown={onKeyDown}
            // A segmented track: the secondary fill, 2px inset, concentric corners (SHAPE-02).
            className={cn(
                "relative flex gap-0.5 rounded-lg bg-secondary p-0.5",
                stacked === "always" && "flex-col",
                stacked === "auto" && "@max-[360px]/choices:flex-col",
                saving && "opacity-60",
                className,
            )}
        >
            {thumb ? (
                <div
                    aria-hidden
                    className={cn(
                        "pointer-events-none absolute left-0 top-0 rounded-md bg-background",
                        ready &&
                            "transition-[transform,width,height] duration-[var(--duration-base)] ease-[var(--ease-out)] motion-reduce:transition-none",
                    )}
                    style={{
                        transform: `translate(${thumb.left}px, ${thumb.top}px)`,
                        width: thumb.width,
                        height: thumb.height,
                    }}
                />
            ) : null}
            {choices.map((choice, index) => {
                const selected = index === selectedIndex
                const button = (
                    <button
                        key={choice.value}
                        ref={(node) => {
                            refs.current[index] = node
                        }}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        tabIndex={index === tabStop ? 0 : -1}
                        // With a reason it stays hoverable, so the tooltip can say why.
                        disabled={disabled || (choice.disabled && !choice.disabledReason)}
                        aria-disabled={choice.disabledReason ? true : undefined}
                        onClick={() => {
                            if (!selected && !off(choice)) onChange(choice.value)
                        }}
                        className={cn(
                            "flex flex-1 cursor-pointer flex-col items-start gap-0.5 text-left rounded-md border-0 px-2.5 py-2 font-[inherit] outline-none transition-colors duration-[var(--duration-fast)]",
                            // Equal shares, but never less than the words of a label-only choice.
                            labelsOnly ? "min-w-fit" : "min-w-0",
                            "focus-ring",
                            "disabled:cursor-not-allowed",
                            // While saving, the track carries the 60%.
                            !saving && "disabled:opacity-60",
                            choice.disabledReason && "cursor-not-allowed opacity-60",
                            stacked === "always" && "flex-none",
                            stacked === "auto" && "@max-[360px]/choices:flex-none",
                            // The thumb draws the selected box by tone, as in Segmented; the choice stays clear above it.
                            "relative bg-transparent",
                            !selected && !off(choice) && "enabled:hover:bg-accent",
                        )}
                    >
                        <span
                            className={cn(
                                // 13/20 on the desktop, 14/20 on a phone (M09).
                                "text-label font-medium leading-5",
                                selected ? "text-foreground" : "text-muted-foreground",
                            )}
                        >
                            {choice.icon ? (
                                <span className="mr-1.5 inline-flex align-[calc(-2px-var(--lift-label))] in-data-[phone-scale]:align-[-3.5px] [&_svg]:size-3.5 in-data-[phone-scale]:[&_svg]:size-4.5">
                                    {choice.icon}
                                </span>
                            ) : null}
                            {choice.label}
                        </span>
                        {choice.note ? (
                            <span className="text-meta font-normal text-muted-foreground">
                                {choice.note}
                            </span>
                        ) : null}
                        {choice.disabledReason ? (
                            <span className="sr-only">{choice.disabledReason}</span>
                        ) : null}
                    </button>
                )
                return choice.disabledReason ? (
                    <SimpleTooltip key={choice.value} title={choice.disabledReason}>
                        {button}
                    </SimpleTooltip>
                ) : (
                    button
                )
            })}
        </div>
    )
    // The query needs a box around the track: an element cannot query its own width.
    return stacked === "auto" ? <div className="@container/choices">{track}</div> : track
}
