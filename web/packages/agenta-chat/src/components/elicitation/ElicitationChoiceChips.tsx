/**
 * The options of one question as chips in a row, for the one-screen layout of the question card.
 *
 * Used for single choice (`enum`, `oneOf`), yes / no (`boolean`) and multiple choice. The chip is
 * the onboarding question chip (`web/mobile/src/features/onboarding/OnboardingQuestion.tsx`) at the
 * card's text size. One line under the row shows the description of the chip under the pointer or
 * the keyboard focus, else of the picked chip, so the reason for an option shows without a tooltip.
 *
 * Keyboard: the row is one tab stop (the picked chip, else the first). The arrows move between
 * chips; on a single choice they also pick, like radio buttons. Enter and Space press the focused
 * chip, as on any button.
 */
import {useId, useMemo, useRef, useState} from "react"

import {useT} from "@agenta/i18n"
import chatElicitationCatalog from "@agenta/i18n/catalogs/chat.elicitation"
import type {ElicitationStep} from "@agenta/shared/utils"
import {Check} from "@phosphor-icons/react"

import {isMultiSelect, optionRowsFor, selectedRowFor, selectedRowsFor} from "./ElicitationControl"

const CHIP =
    "inline-flex min-h-control box-border cursor-pointer items-center gap-1.5 rounded-md border-0 px-3 py-1.5 text-left text-label text-foreground transition-[background-color,color,opacity] outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-[-2px] disabled:cursor-default disabled:opacity-50"
const CHIP_ON = "bg-selected font-medium ring-1 ring-border-strong"
const CHIP_OFF = "bg-background font-normal ring-1 ring-border enabled:hover:bg-accent"
const INPUT =
    "h-8 w-full rounded-md border border-solid border-border bg-background px-2.5 text-label text-foreground outline-none focus-ring-field"
/** The invisible tap extension the card's buttons use on touch, for a 44px tap area. */
const TOUCH = "relative after:absolute after:-inset-x-1 after:-inset-y-2 after:content-['']"

export interface ElicitationChoiceChipsProps {
    step: ElicitationStep
    value: unknown
    /** The id of the question label, which names the group. */
    labelledBy: string
    touch?: boolean
    disabled?: boolean
    /** The id of this question's error message, when Accept found a problem with it. */
    errorId?: string
    onChange: (value: unknown) => void
}

export const ElicitationChoiceChips = ({
    step,
    value,
    labelledBy,
    touch,
    disabled,
    errorId,
    onChange,
}: ElicitationChoiceChipsProps) => {
    const t = useT(chatElicitationCatalog)
    const rows = useMemo(() => optionRowsFor(step), [step])
    const multi = isMultiSelect(step)
    const descriptionId = useId()
    const chipRefs = useRef<(HTMLButtonElement | null)[]>([])
    const otherRef = useRef<HTMLInputElement>(null)

    const otherIndex = rows.length && rows[rows.length - 1].value === null ? rows.length - 1 : -1
    const listed = useMemo(
        () => new Set((step.options ?? []).map((option) => option.value)),
        [step],
    )
    const picked = Array.isArray(value) ? (value as string[]) : []

    // A single choice holds the typed text itself; a multiple choice holds it as one more entry.
    const selected = selectedRowFor(step, value)
    const checked = selectedRowsFor(step, value)
    const typedOther = multi
        ? (picked.find((item) => !listed.has(item)) ?? "")
        : selected === otherIndex && otherIndex >= 0
          ? String(value ?? "")
          : ""
    // Picking "Other…" opens the field before anything is typed, so it cannot hang on the value.
    const [otherOpen, setOtherOpen] = useState(typedOther !== "")
    const showOther = otherIndex >= 0 && (otherOpen || typedOther !== "")
    // While the field is open on a single choice, the value is the typed text, even when that
    // text matches a listed option on the way ("Red" while typing "Redwood").
    const typingOther = !multi && otherIndex >= 0 && otherOpen
    const otherText = typingOther ? String(value ?? "") : typedOther

    const isOn = (index: number) =>
        index === otherIndex
            ? showOther
            : multi
              ? checked.has(index)
              : !typingOther && index === selected

    // The pointer or the keyboard focus, which the description line follows.
    const [pointed, setPointed] = useState<number | null>(null)
    const shownIndex = pointed ?? (multi || typingOther ? -1 : selected)
    const hasDescriptions = rows.some((row) => row.description)
    const description = rows[shownIndex]?.description ?? ""

    const firstOn = rows.findIndex((_, index) => isOn(index))
    const tabStop = firstOn >= 0 ? firstOn : 0

    const focusOther = () =>
        requestAnimationFrame(() => otherRef.current?.focus({preventScroll: true}))

    const press = (index: number) => {
        if (disabled) return
        const row = rows[index]
        if (index === otherIndex) {
            if (multi) {
                if (showOther) {
                    setOtherOpen(false)
                    onChange(picked.filter((item) => listed.has(item)))
                } else {
                    setOtherOpen(true)
                    focusOther()
                }
                return
            }
            if (!otherOpen) onChange("")
            setOtherOpen(true)
            focusOther()
            return
        }
        if (row.value === null) return
        if (multi) {
            onChange(
                picked.includes(row.value)
                    ? picked.filter((item) => item !== row.value)
                    : [...picked, row.value],
            )
            return
        }
        setOtherOpen(false)
        onChange(step.kind === "boolean" ? row.value === "true" : row.value)
    }

    const onKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
        const delta =
            event.key === "ArrowRight" || event.key === "ArrowDown"
                ? 1
                : event.key === "ArrowLeft" || event.key === "ArrowUp"
                  ? -1
                  : 0
        if (!delta || event.metaKey || event.ctrlKey || event.altKey) return
        event.preventDefault()
        const next = (index + delta + rows.length) % rows.length
        chipRefs.current[next]?.focus({preventScroll: true})
        // Radio behavior: on a single choice the arrows pick. The "Other…" chip only takes focus,
        // so arrowing past it does not open a field.
        if (!multi && next !== otherIndex) press(next)
    }

    const nextOtherValue = (text: string): unknown => {
        if (!multi) return text
        const kept = picked.filter((item) => listed.has(item))
        return text.trim() ? [...kept, text] : kept
    }

    return (
        <>
            <div
                role={multi ? "group" : "radiogroup"}
                aria-labelledby={labelledBy}
                aria-invalid={errorId ? true : undefined}
                aria-errormessage={errorId}
                className="flex flex-wrap gap-1.5"
            >
                {rows.map((row, index) => {
                    const on = isOn(index)
                    const isOther = index === otherIndex
                    return (
                        <button
                            key={row.label}
                            ref={(element) => {
                                chipRefs.current[index] = element
                            }}
                            type="button"
                            role={multi ? "checkbox" : "radio"}
                            aria-checked={on}
                            aria-describedby={
                                row.description ? `${descriptionId}-${index}` : undefined
                            }
                            tabIndex={index === tabStop ? 0 : -1}
                            disabled={disabled}
                            data-elicitation-chip
                            onClick={() => press(index)}
                            onKeyDown={(event) => onKeyDown(event, index)}
                            onPointerEnter={() => setPointed(index)}
                            onPointerLeave={() => setPointed(null)}
                            onFocus={() => setPointed(index)}
                            onBlur={() => setPointed(null)}
                            className={`${CHIP} ${on ? CHIP_ON : CHIP_OFF} ${touch ? TOUCH : ""}`}
                        >
                            {isOther ? t("chat.elicitation.otherChip") : row.label}
                            {on && !isOther ? (
                                <Check size={12} aria-hidden className="shrink-0" />
                            ) : null}
                            {row.description ? (
                                <span id={`${descriptionId}-${index}`} className="sr-only">
                                    {row.description}
                                </span>
                            ) : null}
                        </button>
                    )
                })}
            </div>
            {showOther ? (
                <input
                    ref={otherRef}
                    data-elicitation-other
                    aria-label={t("chat.elicitation.otherTypeValue")}
                    placeholder={t("chat.elicitation.otherTypeValue")}
                    value={otherText}
                    disabled={disabled}
                    onChange={(event) => onChange(nextOtherValue(event.target.value))}
                    className={INPUT}
                />
            ) : null}
            {/* Reserved whenever the question has descriptions, so the card does not jump. */}
            {hasDescriptions ? (
                <p
                    aria-hidden
                    data-elicitation-description
                    className="m-0 min-h-4 text-meta leading-snug text-muted-foreground"
                >
                    {description}
                </p>
            ) : null}
        </>
    )
}
