/**
 * The field for a `list` step: entries as chips, added one at a time with ↵ or a comma, so what
 * the agent receives is what the user saw.
 */
import {useEffect, useRef, useState, type KeyboardEvent, type Ref} from "react"

import {useT} from "@agenta/i18n"
import chatElicitationCatalog from "@agenta/i18n/catalogs/chat.elicitation"
import {cn} from "@agenta/ui/styles"
import {Badge} from "@agenta/ui/ui"
import {X} from "@phosphor-icons/react"

export interface ElicitationChipsProps {
    value: unknown
    label: string
    /** A phone: no ↵ hint. */
    phone?: boolean
    disabled?: boolean
    errorId?: string
    inputRef: Ref<HTMLInputElement>
    onChange: (value: string[]) => void
}

/** Tolerates the comma string a draft from before chips still holds. */
const chipsOf = (value: unknown): string[] => {
    if (Array.isArray(value))
        return value.filter((item): item is string => typeof item === "string")
    if (typeof value !== "string") return []
    return value
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean)
}

export const ElicitationChips = ({
    value,
    label,
    phone,
    disabled,
    errorId,
    inputRef,
    onChange,
}: ElicitationChipsProps) => {
    const t = useT(chatElicitationCatalog)
    const [draft, setDraft] = useState("")
    // The chip a duplicate entry points at: it flashes, and a word shows under the field.
    const [dupe, setDupe] = useState<string | null>(null)
    const chips = chipsOf(value)
    const boxRef = useRef<HTMLDivElement>(null)

    useEffect(() => {
        if (!dupe) return
        const timer = setTimeout(() => setDupe(null), 1600)
        return () => clearTimeout(timer)
    }, [dupe])

    const commit = (text: string) => {
        const entry = text.trim()
        if (!entry) return
        // A duplicate keeps the draft, so the field does not seem to eat the keystrokes.
        if (chips.includes(entry)) {
            setDupe(entry)
            return
        }
        setDraft("")
        setDupe(null)
        onChange([...chips, entry])
    }

    const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return
        // ⌘↵ belongs to the dock.
        if (event.key === "Enter" && !event.metaKey && !event.ctrlKey) {
            event.preventDefault()
            commit(draft)
            return
        }
        if (event.key === ",") {
            event.preventDefault()
            commit(draft)
            return
        }
        if (event.key === "Backspace" && draft === "" && chips.length) {
            event.preventDefault()
            onChange(chips.slice(0, -1))
        }
    }

    return (
        <div className="flex flex-col gap-1">
            <div
                ref={boxRef}
                onClick={() => boxRef.current?.querySelector("input")?.focus({preventScroll: true})}
                className={cn(
                    "box-border flex min-h-control w-full cursor-text flex-wrap items-center gap-1 rounded-control border border-solid border-input px-2 py-1 focus-ring-field",
                    errorId && "border-destructive",
                    disabled && "pointer-events-none opacity-50",
                )}
            >
                {chips.map((chip) => (
                    <Badge
                        key={chip}
                        className={cn(
                            "gap-1 pr-1 transition-colors duration-fast motion-reduce:transition-none",
                            dupe === chip && "bg-warning/10 text-warning",
                        )}
                    >
                        <span className="truncate">{chip}</span>
                        <button
                            type="button"
                            aria-label={t("chat.elicitation.removeChip", {chip})}
                            disabled={disabled}
                            onClick={(event) => {
                                event.stopPropagation()
                                onChange(chips.filter((item) => item !== chip))
                            }}
                            className="flex cursor-pointer items-center border-0 bg-transparent p-0 text-muted-foreground hover:text-foreground"
                        >
                            <X size={9} />
                        </button>
                    </Badge>
                ))}
                <input
                    ref={inputRef}
                    aria-label={label}
                    aria-invalid={errorId ? true : undefined}
                    aria-errormessage={errorId}
                    disabled={disabled}
                    value={draft}
                    placeholder={chips.length ? "" : t("chat.elicitation.addOne")}
                    onKeyDown={onKeyDown}
                    onChange={(event) => {
                        setDraft(event.target.value)
                        setDupe(null)
                    }}
                    // A word left behind on blur would read as lost.
                    onBlur={() => commit(draft)}
                    className="min-w-[72px] flex-1 border-none bg-transparent font-[inherit] text-label text-foreground outline-none placeholder:text-muted-foreground"
                />
                {phone ? null : (
                    <kbd
                        aria-hidden
                        className="ml-auto shrink-0 pr-0.5 font-sans text-caption text-muted-foreground"
                    >
                        ↵
                    </kbd>
                )}
            </div>
            {dupe ? (
                <p role="status" className="m-0 text-meta text-warning">
                    {t("chat.elicitation.duplicate", {chip: dupe})}
                </p>
            ) : null}
        </div>
    )
}
