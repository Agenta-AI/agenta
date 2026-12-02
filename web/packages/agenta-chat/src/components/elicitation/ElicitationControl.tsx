/**
 * The control for one question step: text, number, multiline, or a list of pickable rows.
 *
 * Options render one per ROW rather than behind a dropdown — the whole point of the docked card is
 * that the choices are visible without a second click. Rows carry a digit so a keyboard user picks
 * without leaving home row; past the ninth the digit runs out but the row still clicks and arrows.
 */
import {useEffect, useId, useMemo, useRef} from "react"

import {createT, useT} from "@agenta/i18n"
import chatElicitationCatalog from "@agenta/i18n/catalogs/chat.elicitation"
import {dayjs, type ElicitationStep} from "@agenta/shared/utils"
import {AutosizeTextarea, DateTimePicker, SimpleTooltip} from "@agenta/ui/composed"
import {DatePicker, Input, Spinner} from "@agenta/ui/ui"
import {Check, Info} from "@phosphor-icons/react"

import {ElicitationChips} from "./ElicitationChips"

/** Enough rows to see the shape of the list; past this it scrolls rather than growing the card.
 * Rows carry `shrink-0`: they are flex children of a capped column, so without it a list that
 * overflows squashes every row instead of scrolling, and the more options a step has the thinner
 * they get. */
export const OPTIONS_MAX_H = 220
/** Digits address the first nine rows. */
/** Rows past this one keep their number but lose the digit shortcut: there is no key for 10.
 * The number is the row's position, not a promise of an accelerator, so every row shows one —
 * a bare `·` told the reader nothing and made a long list unreferenceable. */
export const MAX_DIGIT_ROWS = 9

const tNow = createT(chatElicitationCatalog)

export interface OptionRow {
    /** The value picked, or null for the trailing "Other" row. */
    value: string | null
    label: string
    description?: string
}

/** Whether this step's rows toggle (many answers) rather than pick (one answer). */
export const isMultiSelect = (step: ElicitationStep | null): boolean => step?.kind === "multiselect"

/** The rows a step offers, including its trailing "Other". Empty when nothing is pickable. */
export const optionRowsFor = (step: ElicitationStep | null): OptionRow[] => {
    if (!step) return []
    if (step.kind === "boolean")
        return [
            {value: "true", label: tNow("chat.elicitation.yes")},
            {value: "false", label: tNow("chat.elicitation.no")},
        ]
    if (step.kind !== "enum" && step.kind !== "multiselect") return []
    if (!step.options?.length) return []
    const rows: OptionRow[] = step.options.map((option) => ({
        value: option.value,
        label: option.label,
        ...(option.description ? {description: option.description} : {}),
    }))
    return step.allowOther
        ? [...rows, {value: null, label: tNow("chat.elicitation.otherTypeValue")}]
        : rows
}

/** The picked options on a multi-select, as a set of row indexes. */
export const selectedRowsFor = (step: ElicitationStep | null, value: unknown): Set<number> => {
    const chosen = new Set<number>()
    if (!isMultiSelect(step) || !Array.isArray(value)) return chosen
    optionRowsFor(step).forEach((row, index) => {
        if (row.value !== null && (value as string[]).includes(row.value)) chosen.add(index)
    })
    return chosen
}

/** Which row the current value sits on. `-1` when the value came from the Other input. */
export const selectedRowFor = (step: ElicitationStep | null, value: unknown): number => {
    const rows = optionRowsFor(step)
    if (!rows.length) return -1
    if (step?.kind === "boolean") return typeof value === "boolean" ? (value ? 0 : 1) : -1
    if (isMultiSelect(step)) return -1
    const index = rows.findIndex((row) => row.value !== null && row.value === value)
    if (index >= 0) return index
    // A non-empty value matching nothing was typed into the Other row.
    return typeof value === "string" && value.trim() !== "" ? rows.length - 1 : -1
}

const listedValues = (step: ElicitationStep): Set<string> =>
    new Set((step.options ?? []).map((option) => option.value))

/**
 * The text typed into the "Other" field. A single choice holds it as the value itself, while the
 * Other row is the active one; a multiple choice holds it as the one entry no option lists.
 */
export const otherTextFor = (
    step: ElicitationStep,
    value: unknown,
    otherActive: boolean,
): string => {
    if (!isMultiSelect(step)) return otherActive ? String(value ?? "") : ""
    const listed = listedValues(step)
    const picked = Array.isArray(value) ? (value as string[]) : []
    return picked.find((item) => !listed.has(item)) ?? ""
}

/**
 * The answer after `text` is typed into the "Other" field. A multiple choice's Other is one MORE
 * answer, never a replacement for the toggled ones: writing the scalar straight through dropped
 * every picked option and put a string on a wire the schema declared as an array.
 */
export const withOtherText = (step: ElicitationStep, value: unknown, text: string): unknown => {
    if (!isMultiSelect(step)) return text
    const listed = listedValues(step)
    const kept = (Array.isArray(value) ? (value as string[]) : []).filter((item) =>
        listed.has(item),
    )
    return text.trim() ? [...kept, text] : kept
}

/** Marks the card's root, so a control can tell focus inside the card from focus elsewhere. */
export const CARD_ATTR = "data-elicitation-card"

/**
 * Whether the user is typing in a field outside `container` — the composer, most often. The card
 * appears mid-run, often mid-keystroke, and taking focus then turns the next typed character into
 * an answer. Focus inside the card (moving between steps) never counts.
 */
export const isEditingOutside = (container: Element | null | undefined): boolean => {
    const active = document.activeElement as HTMLElement | null
    if (!active || container?.contains(active)) return false
    return active.tagName === "INPUT" || active.tagName === "TEXTAREA" || active.isContentEditable
}

/** Date steps hold the WIRE string, never a dayjs object: drafts round-trip through JSON, and
 * `serializeElicitationContent` passes an already-correct string straight through. */
const isDateKind = (step: ElicitationStep): boolean =>
    step.kind === "date" || step.kind === "date-time"

const dateValueOf = (value: unknown) => {
    if (typeof value !== "string" || !value.trim()) return undefined
    const parsed = dayjs(value)
    return parsed.isValid() ? parsed : undefined
}

export interface ElicitationControlProps {
    step: ElicitationStep
    value: unknown
    cursor: number
    /** Suppress the keyboard affordances on a surface that has no keyboard. */
    touch?: boolean
    /** A settle is in flight: rows stop taking clicks, so a second click cannot send twice. */
    disabled?: boolean
    /** The selected row IS the in-flight settle (a one-shot pick), so it spins in place. */
    pending?: boolean
    onChange: (value: unknown) => void
    /** Pick a row: sets the value AND advances (single-select only). */
    /** Picks a row. A multi-select toggles instead of advancing — the caller owns that rule. */
    onPick: (row: OptionRow, index: number) => void
    onCursor: (index: number) => void
    /** Enter on a single-line field. The textarea, the pickers and the chip field all have their
     * own use for the key, so only text and number hand it back to the form. */
    onSubmit: () => void
    /** Enter in a single-line field: commit this answer and move on. */
    /** Focus the field when the step shows. Off where several questions share one screen. */
    autoFocus?: boolean
    /** Print the "⌘/Ctrl+Enter to continue" hint in the textarea. Off on one screen, where the
     * Accept button's tooltip names the shortcut. */
    shortcutHint?: boolean
}

const inputCls =
    "h-8 w-full rounded-md border border-solid border-border bg-background px-2.5 text-label text-foreground outline-none focus-ring-field"

export const ElicitationControl = ({
    step,
    value,
    cursor,
    touch,
    disabled,
    pending,
    onChange,
    onPick,
    onCursor,
    onSubmit,
    autoFocus = true,
    shortcutHint = true,
}: ElicitationControlProps) => {
    const t = useT(chatElicitationCatalog)
    const rows = useMemo(() => optionRowsFor(step), [step])
    const multi = isMultiSelect(step)
    const selected = selectedRowFor(step, value)
    const checked = selectedRowsFor(step, value)
    // Land the cursor on the answer this step already holds. It used to reset to the first row, so
    // a step with a default showed a lit row 1 beside a picked row 2, which reads as a hover the
    // pointer left behind. Keyed to the step, so arrowing away from the answer still works.
    // A single-line field has no other meaning for Enter, and "type, Enter, next" is the habit
    // everywhere else. Only text and number use this; every richer control keeps the key.
    const submitOnEnter = (event: React.KeyboardEvent) => {
        // An IME's Enter commits the candidate, not the answer: submitting here sends a half-typed
        // word and leaves the composition orphaned. Safari can report the final Enter with
        // `isComposing` already false, but still sends it as keyCode 229.
        if (event.nativeEvent.isComposing || event.keyCode === 229) return
        if (event.key !== "Enter" || event.metaKey || event.ctrlKey || event.shiftKey) return
        event.preventDefault()
        onSubmit()
    }

    const landedRef = useRef<string | null>(null)
    useEffect(() => {
        if (landedRef.current === step.name) return
        landedRef.current = step.name
        const first = selected >= 0 ? selected : Math.min(...(checked.size ? [...checked] : [0]))
        if (first > 0) onCursor(first)
    }, [step.name, selected, checked, onCursor])
    // Enter commits and moves on — including in the textarea, matching the chat composer's rule.
    // Shift+Enter is the newline there, as it is in the composer.

    // One ref for whichever single-line-or-textarea control this step renders, so the focus effect
    // below does not have to know which branch ran.
    const fieldRef = useRef<HTMLInputElement | HTMLTextAreaElement>(null)
    const otherRef = useRef<HTMLInputElement>(null)
    const dateBoxRef = useRef<HTMLDivElement>(null)
    const cursorRowRef = useRef<HTMLDivElement>(null)
    const describedBy = useId()

    // Past the sixth row the list scrolls, and an arrow key was moving a cursor nobody could see.
    // `block: "nearest"` is load-bearing: anything else scrolls the transcript behind the dock.
    // Optional call because jsdom does not implement it, and a missing scroll must never throw.
    useEffect(() => {
        cursorRowRef.current?.scrollIntoView?.({block: "nearest"})
    }, [cursor])

    // Focus follows the step — on first render and on every move, forward or back — so a typed
    // answer never needs a click first. `preventScroll` is non-negotiable: a bare .focus() inside
    // the transcript's scroller fights the same frame's scroll write, which was a named jitter cause.
    useEffect(() => {
        if (rows.length || !autoFocus) return
        const frame = requestAnimationFrame(() => {
            const card = (fieldRef.current ?? dateBoxRef.current)?.closest(`[${CARD_ATTR}]`)
            if (isEditingOutside(card)) return
            // A picker exposes no ref, so reach for its trigger. Without this a date step leaves
            // focus on the body and every card-level shortcut goes dead until the user clicks.
            if (step.kind === "date" || step.kind === "date-time") {
                dateBoxRef.current?.querySelector("button")?.focus({preventScroll: true})
                return
            }
            const el = fieldRef.current
            if (!el) return
            el.focus({preventScroll: true})
            // Caret to the end, not the start: stepping BACK to a filled answer should continue it.
            const end = el.value.length
            try {
                el.setSelectionRange(end, end)
            } catch {
                // number inputs reject setSelectionRange; focus alone is enough there
            }
        })
        return () => cancelAnimationFrame(frame)
    }, [step.name, step.kind, rows.length, autoFocus])

    if (rows.length) {
        const otherActive =
            !multi && selected === rows.length - 1 && rows[rows.length - 1].value === null
        const otherText = otherTextFor(step, value, otherActive)
        const nextOtherValue = (text: string): unknown => withOtherText(step, value, text)

        return (
            <div
                className="flex flex-col gap-1.5 overflow-y-auto"
                style={{maxHeight: OPTIONS_MAX_H}}
                role={multi ? "group" : "radiogroup"}
                aria-label={step.label}
            >
                {rows.map((row, index) => {
                    const isOther = row.value === null
                    const isSelected = multi ? checked.has(index) : index === selected
                    const isCursor = index === cursor
                    return (
                        <div
                            key={row.label}
                            ref={isCursor ? cursorRowRef : undefined}
                            role={multi ? "checkbox" : "radio"}
                            aria-checked={isSelected}
                            aria-disabled={disabled || undefined}
                            tabIndex={-1}
                            aria-describedby={
                                row.description ? `${describedBy}-${index}` : undefined
                            }
                            onClick={() => {
                                if (disabled) return
                                // The Other row is a text field, not an answer: focus it instead of
                                // committing an empty pick and moving on.
                                if (isOther) {
                                    onCursor(index)
                                    otherRef.current?.focus({preventScroll: true})
                                    return
                                }
                                // A click is deliberate where a hover is not, so it takes the
                                // keyboard cursor with it: arrowing afterwards carries on from the
                                // row the user just touched.
                                onCursor(index)
                                onPick(row, index)
                            }}
                            // Three states, two fills: a picked row takes the strongest one plus
                            // the weight and the check, while the pointer and the keyboard cursor
                            // share a lighter tint. They used to share the SELECTED fill, which
                            // made merely pointing at a row look like having chosen it. Hover
                            // belongs to CSS so it leaves when the pointer does — driving it from
                            // state stranded the last hovered row lit.
                            className={`flex h-8 shrink-0 items-center gap-2 rounded-sm px-2 text-label font-normal ${
                                disabled ? "cursor-default" : "cursor-pointer"
                            } ${
                                isSelected
                                    ? "bg-selected font-medium"
                                    : isCursor
                                      ? "bg-accent"
                                      : disabled
                                        ? ""
                                        : "hover:bg-accent"
                            }`}
                        >
                            <span className="shrink-0 text-caption tabular-nums text-foreground">
                                {`${index + 1}.`}
                            </span>
                            {isOther ? (
                                <input
                                    ref={otherRef}
                                    data-elicitation-other
                                    value={otherText}
                                    placeholder={t("chat.elicitation.otherTypeValue")}
                                    disabled={disabled}
                                    // Enter commits the typed value, as it does in the plain text
                                    // field: this row is a field too, only dressed as an option.
                                    onKeyDown={submitOnEnter}
                                    onChange={(event) =>
                                        onChange(nextOtherValue(event.target.value))
                                    }
                                    className="min-w-0 flex-1 border-none bg-transparent text-label font-normal text-foreground outline-none placeholder:text-muted-foreground"
                                />
                            ) : (
                                <>
                                    <span className="truncate">{row.label}</span>
                                    {row.description ? (
                                        <SimpleTooltip
                                            title={row.description}
                                            // To the side, not above: the default covered the rows
                                            // the reader is comparing this one against.
                                            side="right"
                                        >
                                            <span
                                                // Not focusable on purpose: a tab stop in every row
                                                // would fight the arrow-key navigation. The row's
                                                // aria-describedby carries the same words.
                                                tabIndex={-1}
                                                onClick={(event) => event.stopPropagation()}
                                                className="flex shrink-0 items-center text-muted-foreground hover:text-foreground"
                                            >
                                                <Info size={11} />
                                            </span>
                                        </SimpleTooltip>
                                    ) : null}
                                    {row.description ? (
                                        <span id={`${describedBy}-${index}`} className="sr-only">
                                            {row.description}
                                        </span>
                                    ) : null}
                                </>
                            )}
                            {/* One trailing slot: a picked row shows its check and drops the
                                shortcut hints, which have nothing left to teach on it. Single
                                and multi alike — a chosen row is a chosen row. */}
                            {isSelected && !isOther ? (
                                pending ? (
                                    <Spinner
                                        aria-label={t("chat.elicitation.sending")}
                                        className="ml-auto size-3 text-foreground"
                                    />
                                ) : (
                                    <Check
                                        size={12}
                                        aria-hidden
                                        className="ml-auto shrink-0 text-foreground"
                                    />
                                )
                            ) : isCursor && !touch && !disabled ? (
                                <span className="ml-auto flex shrink-0 items-center gap-1.5 text-caption text-muted-foreground">
                                    <kbd className="font-sans">↑</kbd>
                                    <kbd className="font-sans">↓</kbd>
                                    <kbd className="font-sans">↵</kbd>
                                </span>
                            ) : null}
                        </div>
                    )
                })}
            </div>
        )
    }

    if (isDateKind(step)) {
        const current = dateValueOf(value)
        // The wire is pinned to ISO by the golden fixtures: YYYY-MM-DD for a date, full ISO for a
        // date-time. Emitting that here keeps drafts, validation and serialization on plain strings.
        const emit = (next: ReturnType<typeof dayjs> | undefined) => {
            if (!next) return onChange(undefined)
            onChange(step.kind === "date" ? next.format("YYYY-MM-DD") : next.toISOString())
        }
        // The trigger is a Button, whose 4px focus ring reads as broken beside the 1px border every
        // other field in this card focuses with. Overridden here rather than in @agenta/ui: this is
        // the card's own focus language, not a change every DatePicker should inherit. DateTimePicker
        // holds two triggers and forwards className to their wrapper, hence the descendant reach.
        // The placeholder stays generic: the schema's own words are already on the question line
        // above, and a sentence-length hint overflowed the trigger. Truncated as a backstop.
        return (
            <div ref={dateBoxRef}>
                {step.kind === "date" ? (
                    <DatePicker
                        value={current}
                        onChange={emit}
                        aria-label={step.label}
                        placeholder={t("chat.elicitation.pickDate")}
                        className="min-w-0 focus-ring-field [&>span]:truncate"
                    />
                ) : (
                    <DateTimePicker
                        value={current}
                        onChange={emit}
                        aria-label={step.label}
                        placeholder={t("chat.elicitation.pickDateTime")}
                        className="[&_button]:min-w-0 focus-ring [&_button]:focus-visible:border-ring [&_span]:truncate"
                    />
                )}
            </div>
        )
    }

    if (step.kind === "list") {
        return (
            <ElicitationChips
                value={value}
                label={step.label}
                touch={touch}
                inputRef={fieldRef as React.Ref<HTMLInputElement>}
                onChange={onChange}
            />
        )
    }

    if (step.kind === "multiline") {
        return (
            <AutosizeTextarea
                ref={fieldRef as React.Ref<HTMLTextAreaElement>}
                aria-label={step.label}
                value={String(value ?? "")}
                // Enter is the newline here, as it is in any textarea. The key worth teaching is
                // the one that leaves the step.
                placeholder={
                    touch || !shortcutHint ? undefined : t("chat.elicitation.continueShortcut")
                }
                // Capped: past this the card scrolls the textarea rather than growing the dock.
                autoSize={{minRows: 3, maxRows: 8}}
                onChange={(event) => onChange(event.target.value)}
                className="text-label"
            />
        )
    }

    if (step.kind === "number") {
        return (
            <Input
                ref={fieldRef as React.Ref<HTMLInputElement>}
                type="number"
                aria-label={step.label}
                value={value === undefined || value === null ? "" : String(value)}
                onChange={(event) =>
                    onChange(event.target.value === "" ? undefined : Number(event.target.value))
                }
                className={inputCls}
            />
        )
    }

    return (
        <Input
            ref={fieldRef as React.Ref<HTMLInputElement>}
            aria-label={step.label}
            value={String(value ?? "")}
            // No placeholder: the schema's words are already on the question line above, and
            // repeating a sentence inside the field only overflows it.
            placeholder={undefined}
            onKeyDown={submitOnEnter}
            onChange={(event) => onChange(event.target.value)}
            className={inputCls}
        />
    )
}
