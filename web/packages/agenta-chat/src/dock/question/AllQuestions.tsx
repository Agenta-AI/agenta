import {useId} from "react"

import type {ElicitationStep, ElicitationStepProblem} from "@agenta/shared/utils"

import {ElicitationChoiceChips} from "../../components/elicitation/ElicitationChoiceChips"
import {ElicitationControl} from "../../components/elicitation/ElicitationControl"
import {optionRowsFor} from "../../components/elicitation/options"

import {QuestionLabel} from "./QuestionLabel"
import {useProblemText} from "./useProblemText"

/** Every question as a numbered group: the label, the hint, then the chips or the field. */
export const AllQuestions = ({
    steps,
    values,
    errors,
    phone,
    disabled,
    isSkipped,
    onFocusQuestion,
    onChange,
}: {
    steps: ElicitationStep[]
    values: Record<string, unknown>
    errors: Record<string, ElicitationStepProblem>
    phone: boolean
    disabled: boolean
    isSkipped: (name: string) => boolean
    /** The question that holds focus: Skip skips it. */
    onFocusQuestion: (name: string) => void
    onChange: (name: string, value: unknown) => void
}) => {
    const baseId = useId()
    const problemText = useProblemText()
    return (
        <div className="flex flex-col gap-5">
            {steps.map((step, index) => {
                const labelId = `${baseId}-${index}`
                const error = Object.hasOwn(errors, step.name) ? errors[step.name] : null
                const errorId = error ? `${labelId}-error` : undefined
                const hasRows = optionRowsFor(step).length > 0
                return (
                    <div
                        key={step.name}
                        data-question={step.name}
                        role={hasRows ? undefined : "group"}
                        aria-labelledby={hasRows ? undefined : labelId}
                        className="flex shrink-0 flex-col gap-1.5"
                        onFocus={() => onFocusQuestion(step.name)}
                        onPointerDown={() => onFocusQuestion(step.name)}
                    >
                        <QuestionLabel
                            id={labelId}
                            step={step}
                            position={index + 1}
                            skipped={isSkipped(step.name)}
                        />
                        {hasRows ? (
                            <ElicitationChoiceChips
                                step={step}
                                value={values[step.name]}
                                labelledBy={labelId}
                                disabled={disabled}
                                errorId={errorId}
                                onChange={(value) => onChange(step.name, value)}
                            />
                        ) : (
                            <ElicitationControl
                                step={step}
                                value={values[step.name]}
                                disabled={disabled}
                                errorId={errorId}
                                phone={phone}
                                onChange={(value) => onChange(step.name, value)}
                            />
                        )}
                        {error ? (
                            <p id={errorId} className="m-0 text-meta text-destructive">
                                {problemText(error)}
                            </p>
                        ) : null}
                    </div>
                )
            })}
        </div>
    )
}
