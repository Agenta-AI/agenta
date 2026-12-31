/**
 * The field for one question that has no options: text, long text, number, a list or a date.
 * Option lists are `OptionList` (one at a time) and `ElicitationChoiceChips` (all at once).
 */
import {useEffect, useRef, type KeyboardEvent, type Ref} from "react"

import {useT} from "@agenta/i18n"
import chatElicitationCatalog from "@agenta/i18n/catalogs/chat.elicitation"
import {dayjs, type ElicitationStep} from "@agenta/shared/utils"
import {AutosizeTextarea, DateTimePicker} from "@agenta/ui/composed"
import {DatePicker, Input} from "@agenta/ui/ui"

import {ElicitationChips} from "./ElicitationChips"

export interface ElicitationControlProps {
    step: ElicitationStep
    value: unknown
    disabled?: boolean
    /** The id of the problem shown under the field. */
    errorId?: string
    /** Focus the field when it shows, unless the user works somewhere else. */
    autoFocus?: boolean
    /** A phone: no key hints. */
    phone?: boolean
    onChange: (value: unknown) => void
    /** ↵ in a one-line field (text, number): check and send or move on. */
    onSubmit?: () => void
}

/** Focus may move into the dock only from nowhere or from inside it, never from the composer. */
const mayTakeFocus = (field: Element | null): boolean => {
    const active = document.activeElement
    if (!active || active === document.body) return true
    return Boolean(field?.closest("[data-dock]")?.contains(active))
}

const dateValueOf = (value: unknown) => {
    if (typeof value !== "string" || !value.trim()) return undefined
    const parsed = dayjs(value)
    return parsed.isValid() ? parsed : undefined
}

export const ElicitationControl = ({
    step,
    value,
    disabled,
    errorId,
    autoFocus = false,
    phone,
    onChange,
    onSubmit,
}: ElicitationControlProps) => {
    const t = useT(chatElicitationCatalog)
    const fieldRef = useRef<HTMLInputElement | HTMLTextAreaElement>(null)
    const dateBoxRef = useRef<HTMLDivElement>(null)

    useEffect(() => {
        if (!autoFocus || phone) return
        const frame = requestAnimationFrame(() => {
            const date = dateBoxRef.current?.querySelector("button")
            const target = date ?? fieldRef.current
            if (!target || !mayTakeFocus(target)) return
            target.focus({preventScroll: true})
            if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
                const end = target.value.length
                try {
                    target.setSelectionRange(end, end)
                } catch {
                    // A number field has no selection.
                }
            }
        })
        return () => cancelAnimationFrame(frame)
    }, [step.name, autoFocus, phone])

    const submitOnEnter = (event: KeyboardEvent) => {
        // An IME's Enter commits the candidate; Safari reports it only as keyCode 229.
        if (event.nativeEvent.isComposing || event.keyCode === 229) return
        if (event.key !== "Enter" || event.metaKey || event.ctrlKey || event.shiftKey) return
        event.preventDefault()
        onSubmit?.()
    }

    const invalid = errorId ? true : undefined

    if (step.kind === "date" || step.kind === "date-time") {
        const emit = (next: ReturnType<typeof dayjs> | undefined) => {
            if (!next) return onChange(undefined)
            onChange(step.kind === "date" ? next.format("YYYY-MM-DD") : next.toISOString())
        }
        return (
            <div ref={dateBoxRef} aria-invalid={invalid} aria-errormessage={errorId}>
                {step.kind === "date" ? (
                    <DatePicker
                        value={dateValueOf(value)}
                        onChange={emit}
                        disabled={disabled}
                        aria-label={step.label}
                        placeholder={t("chat.elicitation.pickDate")}
                        className="min-w-0 [&>span]:truncate"
                    />
                ) : (
                    <DateTimePicker
                        value={dateValueOf(value)}
                        onChange={emit}
                        disabled={disabled}
                        placeholder={t("chat.elicitation.pickDateTime")}
                        className="[&_button]:min-w-0 [&_span]:truncate"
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
                phone={phone}
                disabled={disabled}
                errorId={errorId}
                inputRef={fieldRef as Ref<HTMLInputElement>}
                onChange={onChange}
            />
        )
    }

    if (step.kind === "multiline") {
        return (
            <AutosizeTextarea
                ref={fieldRef as Ref<HTMLTextAreaElement>}
                aria-label={step.label}
                aria-invalid={invalid}
                aria-errormessage={errorId}
                disabled={disabled}
                value={String(value ?? "")}
                autoSize={{minRows: 3, maxRows: 8}}
                onChange={(event) => onChange(event.target.value)}
                className="text-label"
            />
        )
    }

    if (step.kind === "number") {
        return (
            <Input
                ref={fieldRef as Ref<HTMLInputElement>}
                type="number"
                aria-label={step.label}
                aria-invalid={invalid}
                aria-errormessage={errorId}
                disabled={disabled}
                value={value === undefined || value === null ? "" : String(value)}
                onKeyDown={submitOnEnter}
                onChange={(event) =>
                    onChange(event.target.value === "" ? undefined : Number(event.target.value))
                }
            />
        )
    }

    return (
        <Input
            ref={fieldRef as Ref<HTMLInputElement>}
            aria-label={step.label}
            aria-invalid={invalid}
            aria-errormessage={errorId}
            disabled={disabled}
            value={String(value ?? "")}
            onKeyDown={submitOnEnter}
            onChange={(event) => onChange(event.target.value)}
        />
    )
}
