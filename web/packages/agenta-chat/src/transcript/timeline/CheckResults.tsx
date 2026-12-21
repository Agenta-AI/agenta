import type {ToolUIPart} from "ai"

import {stepFigure} from "../../model"
import type {ToolTimes} from "../host"

import {StepRows} from "./StepRows"
import {useFigureText} from "./useFigureText"

/** What an open row of checks shows: each check, in order, with what it found. */
export const CheckResults = ({
    calls,
    checks,
    times,
}: {
    calls: readonly ToolUIPart[]
    /** What each call looked at, in the same order. */
    checks: readonly string[]
    times?: ToolTimes
}) => {
    const figureText = useFigureText()
    return (
        <StepRows
            first
            rows={calls.map((call, at) => {
                const figure = stepFigure([call], times?.[call.toolCallId])
                return {
                    key: call.toolCallId,
                    name: (
                        <span className="block text-foreground first-letter:uppercase">
                            {checks[at]}
                        </span>
                    ),
                    value: (
                        <span className="tabular-nums text-muted-foreground">
                            {figure ? figureText(figure) : null}
                        </span>
                    ),
                }
            })}
        />
    )
}
