import {Fragment} from "react"

import type {ToolUIPart} from "ai"

import {stepFigure} from "../../model"
import type {ToolTimes} from "../host"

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
        <dl className="m-0 grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 text-meta tabular-nums text-muted-foreground">
            {calls.map((call, at) => {
                const figure = stepFigure([call], times?.[call.toolCallId])
                return (
                    <Fragment key={call.toolCallId}>
                        <dt className="min-w-0 truncate first-letter:uppercase">{checks[at]}</dt>
                        <dd className="m-0 text-right">{figure ? figureText(figure) : null}</dd>
                    </Fragment>
                )
            })}
        </dl>
    )
}
