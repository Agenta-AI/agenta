import {useState, type SyntheticEvent} from "react"

import {useT} from "@agenta/i18n"
import chatElicitationCatalog from "@agenta/i18n/catalogs/chat.elicitation"
import {formatStepValue, type ElicitationStep} from "@agenta/shared/utils"
import {DockRow} from "@agenta/ui/dock"
import {MenuGlide} from "@agenta/ui/ui"
import {PencilSimple} from "@phosphor-icons/react"

import {optionRowsFor} from "../../components/elicitation/options"

/** The index of the review row an event came from, or null. */
const rowOf = (event: SyntheticEvent): number | null => {
    const row = (event.target as Element).closest<HTMLElement>("[data-review-row]")
    return row ? Number(row.dataset.reviewRow) : null
}

/** An answer as the review row prints it, in the reader's language for yes and no. */
const useAnswerText = () => {
    const t = useT(chatElicitationCatalog)
    return (step: ElicitationStep, value: unknown): string => {
        if (step.kind === "boolean")
            return value ? t("chat.elicitation.yes") : t("chat.elicitation.no")
        if (step.kind === "enum") {
            const row = optionRowsFor(step).find((candidate) => candidate.value === value)
            if (row) return row.label
        }
        return formatStepValue(step, value)
    }
}

/**
 * One row per question: the label left, the answer right ("Skipped" muted). A pencil shows on
 * hover or focus; a click goes back to that question.
 */
export const ReviewList = ({
    steps,
    values,
    isAnswered,
    disabled,
    onEdit,
}: {
    steps: ElicitationStep[]
    values: Record<string, unknown>
    isAnswered: (step: ElicitationStep) => boolean
    disabled: boolean
    onEdit: (index: number) => void
}) => {
    const t = useT(chatElicitationCatalog)
    const answerText = useAnswerText()
    const [hover, setHover] = useState<number | null>(null)
    const [focused, setFocused] = useState<number | null>(null)
    const active = disabled ? null : (hover ?? focused)
    return (
        <div
            data-review-list
            className="-mx-2 flex flex-col"
            onPointerOver={(event) => {
                const row = event.pointerType === "touch" ? null : rowOf(event)
                if (row !== null) setHover(row)
            }}
            onPointerLeave={() => setHover(null)}
            onFocus={(event) =>
                setFocused(event.target.matches(":focus-visible") ? rowOf(event) : null)
            }
            onBlur={() => setFocused(null)}
        >
            <MenuGlide rest={false} />
            {steps.map((step, index) => {
                const answered = isAnswered(step)
                return (
                    <DockRow
                        key={step.name}
                        data-review-row={String(index)}
                        data-glide-active={active === index || undefined}
                        disabled={disabled}
                        aria-label={t("chat.elicitation.editAnswer", {label: step.label})}
                        onClick={() => onEdit(index)}
                        className="z-[1] shrink-0 gap-3"
                        label={
                            <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
                                <span className="truncate">{step.label}</span>
                                <PencilSimple
                                    aria-hidden
                                    size={12}
                                    className="shrink-0 opacity-0 transition-opacity duration-fast ease-out group-hover/row:opacity-100 group-focus-visible/row:opacity-100 motion-reduce:transition-none"
                                />
                            </span>
                        }
                        value={
                            <span
                                className={answered ? "text-foreground" : "text-muted-foreground"}
                            >
                                {answered
                                    ? answerText(step, values[step.name])
                                    : t("chat.elicitation.skipped")}
                            </span>
                        }
                    />
                )
            })}
        </div>
    )
}
