import {useEffect, useId, useRef, useState, type KeyboardEvent, type RefObject} from "react"

import {useT} from "@agenta/i18n"
import chatElicitationCatalog from "@agenta/i18n/catalogs/chat.elicitation"
import type {ElicitationStep} from "@agenta/shared/utils"
import {CheckIcon} from "@agenta/ui/icons"
import {cn, LIFT} from "@agenta/ui/styles"
import {Checkbox, MenuGlide} from "@agenta/ui/ui"

import {
    isMultiSelect,
    otherTextFor,
    selectedRowFor,
    selectedRowsFor,
    withOtherText,
    withoutEntry,
    type OptionRow,
} from "../../components/elicitation/options"

export interface OptionListProps {
    step: ElicitationStep
    rows: OptionRow[]
    value: unknown
    /** The keyboard cursor. */
    cursor: number
    phone: boolean
    disabled: boolean
    /** The row the agent picked as the default, or -1. */
    suggested: number
    errorId?: string
    otherRef: RefObject<HTMLInputElement | null>
    /** A click on a listed row: pick one picks, pick any toggles. */
    onPick: (index: number) => void
    onCursor: (index: number) => void
    /** The answer after a change in the Other field. */
    onOther: (value: unknown) => void
    /** ↵ in the Other field. */
    onSubmit: () => void
}

/**
 * The options of one question as rows: a number chip (pick one, none on a phone) or a checkbox
 * (pick any), the label, the description after it on the same line. One hover fill glides between
 * the rows; the last row may be the Other field.
 */
export const OptionList = ({
    step,
    rows,
    value,
    cursor,
    phone,
    disabled,
    suggested,
    errorId,
    otherRef,
    onPick,
    onCursor,
    onOther,
    onSubmit,
}: OptionListProps) => {
    const t = useT(chatElicitationCatalog)
    const baseId = useId()
    const multi = isMultiSelect(step)
    const listRef = useRef<HTMLDivElement>(null)
    const [hover, setHover] = useState<number | null>(null)

    const otherIndex = rows.at(-1)?.value === null ? rows.length - 1 : -1
    const restored = selectedRowFor(step, value)
    // Typed text that matches an option stays text while the Other field is in use.
    const [otherActive, setOtherActive] = useState(otherIndex >= 0 && restored === otherIndex)
    const [multiDraft, setMultiDraft] = useState<string | null>(null)
    const selected = multi ? -1 : otherActive ? otherIndex : restored
    const checked = selectedRowsFor(step, value)
    const otherText = multi
        ? (multiDraft ?? otherTextFor(step, value, false))
        : otherActive
          ? String(value ?? "")
          : ""

    useEffect(() => {
        listRef.current
            ?.querySelector<HTMLElement>(`[data-row="${cursor}"]`)
            ?.scrollIntoView?.({block: "nearest"})
    }, [cursor])

    const typeOther = (text: string) => {
        if (multi) {
            const base = withoutEntry(value, multiDraft ?? otherTextFor(step, value, false))
            setMultiDraft(text)
            onOther(withOtherText(step, base, text))
            return
        }
        setOtherActive(text.trim() !== "")
        onOther(text)
    }

    const press = (index: number) => {
        if (disabled) return
        onCursor(index)
        if (index === otherIndex) {
            otherRef.current?.focus({preventScroll: true})
            return
        }
        if (!multi) setOtherActive(false)
        onPick(index)
    }

    const onOtherKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return
        if (event.key !== "Enter" || event.metaKey || event.ctrlKey || event.shiftKey) return
        event.preventDefault()
        onSubmit()
    }

    const active = phone ? null : (hover ?? cursor)
    // One description makes every row two-line tall, so the list keeps one rhythm.
    const twoLine = suggested >= 0 || rows.some((row) => row.description)

    return (
        <div
            ref={listRef}
            role={multi ? "group" : "radiogroup"}
            aria-label={step.label}
            aria-invalid={errorId ? true : undefined}
            aria-errormessage={errorId}
            aria-activedescendant={`${baseId}-${cursor}`}
            tabIndex={disabled ? -1 : 0}
            data-option-list
            onPointerLeave={() => setHover(null)}
            // The phone scale puts 4px between menu rows itself.
            className="-mx-2 flex flex-col gap-1 outline-none in-data-[phone-scale]:gap-0"
        >
            <MenuGlide rest={false} />
            {rows.map((row, index) => {
                const isOther = index === otherIndex
                const on = multi
                    ? isOther
                        ? otherText.trim() !== ""
                        : checked.has(index)
                    : index === selected
                const sub = [
                    isOther ? null : row.description,
                    index === suggested ? t("chat.elicitation.suggested") : null,
                ]
                    .filter(Boolean)
                    .join(" · ")
                return (
                    <div
                        key={`${index}-${row.label}`}
                        id={`${baseId}-${index}`}
                        data-row={index}
                        role={multi ? "checkbox" : "radio"}
                        aria-checked={on}
                        aria-disabled={disabled || undefined}
                        aria-label={isOther ? t("chat.elicitation.other") : row.label}
                        aria-description={sub || undefined}
                        data-glide-active={active === index || undefined}
                        onPointerEnter={() => (phone ? undefined : setHover(index))}
                        onClick={() => press(index)}
                        className={cn(
                            "ag-menu-row relative z-[1] box-border flex w-full min-w-0 shrink-0 items-center gap-2 rounded-md px-2 text-label text-foreground",
                            twoLine ? "min-h-row-double py-1.5" : "min-h-row-single py-2",
                            // On a phone only a row that has two lines is taller.
                            "in-data-[phone-scale]:min-h-10 in-data-[phone-scale]:py-1.5",
                            disabled ? "cursor-default opacity-60" : "cursor-pointer",
                            on && !multi && "bg-selected",
                        )}
                    >
                        {multi ? (
                            <Checkbox
                                checked={on}
                                tabIndex={-1}
                                aria-hidden
                                disabled={disabled}
                                className="pointer-events-none rounded-sm border-border-strong enabled:data-[state=checked]:border-primary enabled:data-[state=checked]:bg-primary"
                            />
                        ) : phone ? null : (
                            <span
                                aria-hidden
                                className={cn(
                                    "flex size-5 shrink-0 items-center justify-center rounded-sm bg-secondary text-caption font-medium tabular-nums",
                                    on ? "text-foreground" : "text-muted-foreground",
                                )}
                            >
                                {/* Only 1–9 pick, so later rows keep the box with no number. */}
                                {index < 9 ? index + 1 : null}
                            </span>
                        )}
                        {isOther ? (
                            <input
                                ref={otherRef}
                                aria-label={t("chat.elicitation.other")}
                                placeholder={t("chat.elicitation.other")}
                                value={otherText}
                                disabled={disabled}
                                onFocus={() => onCursor(index)}
                                onKeyDown={onOtherKeyDown}
                                onChange={(event) => typeOther(event.target.value)}
                                className="min-w-0 flex-1 border-none bg-transparent p-0 pb-[calc(2*var(--lift-label))] in-data-[phone-scale]:pb-[calc(2*var(--lift-title))] font-[inherit] text-label text-foreground outline-none placeholder:text-muted-foreground"
                            />
                        ) : (
                            <span
                                className={cn(
                                    "flex min-w-0 flex-1 flex-col",
                                    sub
                                        ? "[translate:0_-0.25px] in-data-[phone-scale]:translate-none in-data-[phone-scale]:gap-0.5"
                                        : LIFT.label,
                                )}
                            >
                                {/* A phone has no hover title to show cut text, so it wraps there. */}
                                <span title={row.label} className={cn(!phone && "truncate")}>
                                    {row.label}
                                </span>
                                {sub ? (
                                    <span
                                        data-row-description
                                        title={sub}
                                        className={cn(
                                            "text-meta text-muted-foreground",
                                            !phone && "truncate",
                                        )}
                                    >
                                        {sub}
                                    </span>
                                ) : null}
                            </span>
                        )}
                        {on && !multi && !isOther ? (
                            <CheckIcon size={14} aria-hidden className="shrink-0 text-foreground" />
                        ) : null}
                    </div>
                )
            })}
        </div>
    )
}
