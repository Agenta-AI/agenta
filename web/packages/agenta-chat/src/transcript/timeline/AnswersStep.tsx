import {useMemo} from "react"

import {richText, useT} from "@agenta/i18n"
import chatActivityCatalog from "@agenta/i18n/catalogs/chat.activity"
import {isInteractionEndedOutput} from "@agenta/shared/clientTools"
import {
    buildElicitationSteps,
    deriveElicitationPartState,
    formatStepValue,
    parseElicitationPayload,
} from "@agenta/shared/utils"
import type {ToolUIPart} from "ai"
import {useAtomValue, useSetAtom} from "jotai"

import {expandedValueAtomFamily, setExpandedAtom, toolRowKey} from "../../state"

import {StepData} from "./StepDetails"
import {StepIcon, type StepVerdict} from "./stepIcons"
import {TimelineStep} from "./TimelineStep"

type AnswersState = "pending" | "unanswered" | "declined" | "not_shown" | "answered"

const VERDICTS: Record<AnswersState, StepVerdict | null> = {
    pending: null,
    unanswered: null,
    declined: null,
    not_shown: "not_shown",
    answered: "answered",
}

const contentOf = (output: unknown): Record<string, unknown> =>
    typeof output === "object" &&
    output !== null &&
    "content" in output &&
    typeof output.content === "object" &&
    output.content !== null
        ? Object.fromEntries(Object.entries(output.content))
        : {}

const answersState = (part: ToolUIPart): AnswersState => {
    const output = part.state === "output-available" ? part.output : undefined
    if (isInteractionEndedOutput(output)) return "unanswered"
    const state = deriveElicitationPartState({
        state: part.state,
        output,
        errorText: part.state === "output-error" ? part.errorText : undefined,
    })
    switch (state) {
        case "pending":
            return "pending"
        case "declined":
        case "cancelled":
            return "declined"
        case "degraded":
            return "not_shown"
        default:
            return "answered"
    }
}

/** A question to the reader: what the dock waits for, then what they said. */
export const AnswersStep = ({part, debug = false}: {part: ToolUIPart; debug?: boolean}) => {
    const t = useT(chatActivityCatalog)
    const key = toolRowKey(part.toolCallId)
    const open = useAtomValue(expandedValueAtomFamily(key)) ?? false
    const setExpanded = useSetAtom(setExpandedAtom)
    const state = answersState(part)
    const {questions, answers} = useMemo(() => {
        const parsed = parseElicitationPayload(part.input)
        if (!parsed.ok) return {questions: 0, answers: []}
        const {steps} = buildElicitationSteps(parsed.payload)
        const content = contentOf(part.state === "output-available" ? part.output : undefined)
        return {
            questions: steps.length,
            answers: steps
                .filter((step) => content[step.name] !== undefined)
                .map((step) => ({
                    key: step.name,
                    label: step.label,
                    value: formatStepValue(step, content[step.name]),
                })),
        }
    }, [part])

    const plain = {count: (words: string) => words}
    const words = () => {
        switch (state) {
            case "pending":
                return questions
                    ? richText(t("chat.activity.needsAnswersTo", {count: questions}), plain)
                    : t("chat.activity.needsAnswerBelow")
            case "unanswered":
                return t("chat.activity.questionUnanswered")
            case "declined":
                return t("chat.activity.youDeclined")
            case "not_shown":
                return t("chat.activity.questionNotShown")
            case "answered":
                return answers.length
                    ? richText(
                          t("chat.activity.youAnsweredQuestions", {count: answers.length}),
                          plain,
                      )
                    : t("chat.activity.youAnsweredPlain")
            default: {
                const unreachable: never = state
                return unreachable
            }
        }
    }

    return (
        <TimelineStep
            icon={<StepIcon icon="ask" verdict={VERDICTS[state]} />}
            words={words()}
            dot={state === "pending" ? "waiting" : "done"}
            toggle={
                (debug && state !== "pending") || (state === "answered" && answers.length)
                    ? {open, onToggle: () => setExpanded({key, value: !open})}
                    : undefined
            }
        >
            {debug ? (
                <StepData call={part} />
            ) : (
                <dl className="m-0 flex min-w-0 flex-col gap-2 rounded-md bg-muted px-3 py-2">
                    {answers.map((answer) => (
                        <div key={answer.key} className="flex min-w-0 flex-col gap-0.5">
                            <dt className="text-meta text-muted-foreground">{answer.label}</dt>
                            <dd className="m-0 break-words text-label text-foreground">
                                {answer.value}
                            </dd>
                        </div>
                    ))}
                </dl>
            )}
        </TimelineStep>
    )
}
