import type {ElicitationStep} from "@agenta/shared/utils"
import {cn} from "@agenta/ui/styles"

/** The question in 500 weight, its number when there are several, and its hint. */
export const QuestionLabel = ({
    id,
    step,
    position,
    clamp = false,
}: {
    id?: string
    step: ElicitationStep
    position?: number
    /** A phone caps the question at three lines. */
    clamp?: boolean
}) => (
    <p
        id={id}
        className={cn(
            "m-0 text-label font-medium text-foreground [text-wrap:pretty]",
            clamp && "line-clamp-3",
        )}
    >
        {position ? `${position}. ` : null}
        {step.label}
        {step.hint ? (
            <span className="font-normal text-muted-foreground"> · {step.hint}</span>
        ) : null}
    </p>
)
