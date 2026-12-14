import type {ElicitationStep} from "@agenta/shared/utils"
import {cn} from "@agenta/ui/styles"

/** The question, then its hint on its own line; a form numbers it and sets it in 500 weight. */
export const QuestionLabel = ({
    id,
    step,
    position,
    clamp = false,
}: {
    id?: string
    step: ElicitationStep
    /** Set only in the all-at-once form. */
    position?: number
    /** A phone caps the question at three lines. */
    clamp?: boolean
}) => (
    <div id={id} data-question-label className="flex flex-col gap-0.5">
        <p
            className={cn(
                "m-0 text-body text-foreground [text-wrap:pretty]",
                position ? "font-medium" : "font-normal",
                clamp && "line-clamp-3",
            )}
        >
            {position ? `${position}. ` : null}
            {step.label}
        </p>
        {step.hint ? <p className="m-0 text-meta text-muted-foreground">{step.hint}</p> : null}
    </div>
)
