import {useT} from "@agenta/i18n"
import chatElicitationCatalog from "@agenta/i18n/catalogs/chat.elicitation"
import type {ElicitationStep} from "@agenta/shared/utils"
import {cn} from "@agenta/ui/styles"

import {REQUEST_TEXT} from "../text"

/** The question, then its hint on its own line; a form numbers it and sets it in 500 weight. */
export const QuestionLabel = ({
    id,
    step,
    position,
    clamp = false,
    skipped = false,
}: {
    id?: string
    step: ElicitationStep
    /** Set only in the all-at-once form. */
    position?: number
    /** A phone caps the question at three lines. */
    clamp?: boolean
    /** The all-at-once form marks a question Skip passed over. */
    skipped?: boolean
}) => {
    const t = useT(chatElicitationCatalog)
    const hint = skipped ? t("chat.elicitation.skipped") : step.hint
    return (
        <div id={id} data-question-label className="flex flex-col gap-0.5">
            <p
                className={cn(
                    "m-0 [text-wrap:pretty]",
                    REQUEST_TEXT,
                    position ? "font-medium" : "font-normal",
                    clamp && "line-clamp-3",
                )}
            >
                {position ? `${position}. ` : null}
                {step.label}
            </p>
            {hint ? <p className="m-0 text-meta text-muted-foreground">{hint}</p> : null}
        </div>
    )
}
