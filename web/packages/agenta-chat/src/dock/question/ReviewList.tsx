import {useT} from "@agenta/i18n"
import chatElicitationCatalog from "@agenta/i18n/catalogs/chat.elicitation"
import {formatStepValue, type ElicitationStep} from "@agenta/shared/utils"
import {cn} from "@agenta/ui/styles"
import {PencilSimple} from "@phosphor-icons/react"

import {optionRowsFor} from "../../components/elicitation/options"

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
    answeredCount,
    skippedCount,
    disabled,
    onEdit,
}: {
    steps: ElicitationStep[]
    values: Record<string, unknown>
    isAnswered: (step: ElicitationStep) => boolean
    answeredCount: number
    skippedCount: number
    disabled: boolean
    onEdit: (index: number) => void
}) => {
    const t = useT(chatElicitationCatalog)
    const answerText = useAnswerText()
    return (
        <>
            <p className="m-0 text-label font-medium text-foreground">
                {t("chat.elicitation.reviewYourAnswers")}
                <span className="font-normal text-muted-foreground">
                    {" · "}
                    {t("chat.elicitation.answeredCount", {count: answeredCount})}
                    {skippedCount > 0
                        ? ` · ${t("chat.elicitation.skippedCount", {count: skippedCount})}`
                        : ""}
                </span>
            </p>
            <div data-review-list className="-mx-1 flex flex-col px-1">
                {steps.map((step, index) => {
                    const answered = isAnswered(step)
                    return (
                        <button
                            key={step.name}
                            type="button"
                            data-review-row
                            disabled={disabled}
                            aria-label={t("chat.elicitation.editAnswer", {label: step.label})}
                            onClick={() => onEdit(index)}
                            className="group/row box-border flex min-h-row-single w-full min-w-0 shrink-0 cursor-pointer items-center gap-3 rounded-md border-0 bg-transparent px-2 text-left font-[inherit] text-label transition-colors duration-fast hover:bg-accent focus-ring-inset disabled:cursor-default motion-reduce:transition-none"
                        >
                            <span className="flex min-w-0 max-w-[55%] shrink-0 items-center gap-1.5 text-muted-foreground">
                                <span className="truncate">{step.label}</span>
                                <PencilSimple
                                    aria-hidden
                                    size={12}
                                    className="shrink-0 opacity-0 transition-opacity duration-fast ease-out group-hover/row:opacity-100 group-focus-visible/row:opacity-100 motion-reduce:transition-none"
                                />
                            </span>
                            <span
                                className={cn(
                                    "ml-auto min-w-0 truncate",
                                    answered ? "text-foreground" : "text-muted-foreground",
                                )}
                            >
                                {answered
                                    ? answerText(step, values[step.name])
                                    : t("chat.elicitation.skipped")}
                            </span>
                        </button>
                    )
                })}
            </div>
        </>
    )
}
