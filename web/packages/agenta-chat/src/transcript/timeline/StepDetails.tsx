import {useContext, useMemo} from "react"

import {useT} from "@agenta/i18n"
import chatActivityCatalog from "@agenta/i18n/catalogs/chat.activity"
import valueViewCatalog from "@agenta/i18n/catalogs/chat.valueView"
import type {ToolUIPart} from "ai"

import {withoutAgentRoot} from "../../assets/shellCommand"
import {formatToolValue, unwrapToolUseError} from "../../assets/toolFormat"
import {
    describedInput,
    parseStepOutput,
    partToolName,
    readStepItem,
    readStepValue,
    stepInput,
    stepResult,
    summaryOf,
} from "../../model"
import {canonicalToolName, type ResolvedToolDisplay} from "../../skin"
import type {ToolTimes} from "../host"

import {CheckResults} from "./CheckResults"
import {StepCard, StepCode} from "./StepCard"
import {StepPayload} from "./StepPayload"
import {StepLevel, StepRows, type StepRow} from "./StepRows"
import {StepValueView, valueRows} from "./StepValueView"
import {StoppedCallContext, useStoppedCall} from "./stoppedCall"

const outputOf = (call: ToolUIPart): unknown =>
    call.state === "output-available" ? call.output : undefined

const errorOf = (call: ToolUIPart): string | undefined =>
    call.state === "output-error" ? call.errorText : undefined

const askedOf = (call: ToolUIPart, isFile: boolean): unknown =>
    stepInput(call.input, {
        isFile,
        isAppTool: canonicalToolName(partToolName(call)) === "run_tool",
    })

const commandOf = ({input}: ToolUIPart): string =>
    typeof input === "object" &&
    input !== null &&
    "command" in input &&
    typeof input.command === "string"
        ? input.command
        : readStepValue(input).kind === "none"
          ? ""
          : formatToolValue(input)

const isBlank = (value: unknown): boolean => value === undefined || value === null || value === ""

/** Whether opening the step shows anything. A cheap look: it runs on every closed row. */
export const hasDetails = (calls: readonly ToolUIPart[], {kind}: ResolvedToolDisplay): boolean =>
    calls.some(
        (call) =>
            !isBlank(outputOf(call)) ||
            !isBlank(errorOf(call)) ||
            readStepValue(kind === "shell" ? call.input : askedOf(call, kind === "file")).kind !==
                "none",
    )

/** Debug mode: the data as it is, nothing left out. */
export const StepData = ({call}: {call: ToolUIPart}) => {
    const t = useT(chatActivityCatalog)
    const output = outputOf(call)
    const error = errorOf(call)
    return (
        <>
            {call.input !== undefined ? (
                <StepPayload label={t("chat.activity.labelInput")} value={call.input} />
            ) : null}
            {error !== undefined ? (
                <StepPayload
                    label={t("chat.activity.labelResult")}
                    value={unwrapToolUseError(error)}
                />
            ) : output !== undefined ? (
                <StepPayload label={t("chat.activity.labelResult")} value={output} />
            ) : null}
        </>
    )
}

/** One call: its input on the first line, then its result by its shape. */
const CallRows = ({
    call,
    isFile,
    first = false,
}: {
    call: ToolUIPart
    isFile: boolean
    first?: boolean
}) => {
    const t = useT(chatActivityCatalog, valueViewCatalog)
    const {asked, line, result} = useMemo(() => {
        const asked = askedOf(call, isFile)
        const output = outputOf(call)
        const read = isFile && typeof output === "string" ? withoutAgentRoot(output) : output
        return {asked, line: summaryOf(asked), result: stepResult(read)}
    }, [call, isFile])
    const error = errorOf(call)
    const cut = useStoppedCall([call])
    const described = useMemo(() => describedInput(partToolName(call), call.input), [call])
    const inputs: StepRow[] = described
        ? described.map(({title, detail}) => ({key: `input-${title}`, name: title, value: detail}))
        : readStepValue(asked).kind === "none"
          ? []
          : [
                {
                    key: "input",
                    name: t("chat.activity.labelInput"),
                    value: line ?? <StepValueView value={asked} />,
                },
            ]
    const [lead = null, ...more] = inputs
    if (error !== undefined)
        return (
            <StepRows
                first={first}
                lead={lead}
                // A call the reader stopped says so above the card: its error is only the stop.
                rows={
                    cut
                        ? more
                        : [
                              ...more,
                              {
                                  key: "note",
                                  name: t("chat.activity.labelNote"),
                                  value: <StepValueView value={unwrapToolUseError(error)} />,
                              },
                          ]
                }
            />
        )
    const {rows, long} = valueRows(result)
    const label = t("chat.activity.labelResult")
    const finished = call.state === "output-available"
    const body = rows.length
        ? // A result that is one text gets its name only next to an input.
          rows.map((row) => (lead && row.key === "value" ? {...row, name: label} : row))
        : finished && Array.isArray(result)
          ? [{key: "value", name: label, value: t("chat.activity.resultCount", {count: 0})}]
          : finished && !lead
            ? [{key: "value", value: t("chat.valueView.noOutput")}]
            : []
    return <StepRows first={first} lead={lead} rows={[...more, ...body]} long={long} />
}

/** Several calls on one row: each by name, and its result under it. */
const callRow = (call: ToolUIPart, at: number, isFile: boolean): StepRow => {
    const result = stepResult(outputOf(call))
    const named = readStepValue(result)
    const label =
        (named.kind === "record" ? named.name : null) ??
        summaryOf(askedOf(call, isFile)) ??
        readStepItem(askedOf(call, isFile)).name
    return {
        key: call.toolCallId,
        value: (
            <StepLevel label={label || String(at + 1)}>
                {() => <CallRows call={call} isFile={isFile} />}
            </StepLevel>
        ),
    }
}

const CallList = ({calls, isFile}: {calls: readonly ToolUIPart[]; isFile: boolean}) => {
    const rows = useMemo(() => calls.map((call, at) => callRow(call, at, isFile)), [calls, isFile])
    return <StepRows first long rows={rows} />
}

/** A command's output; a cut-off one has only the runner's words for the model, so none. */
const shellOutput = (call: ToolUIPart, cutId: string | undefined): unknown =>
    outputOf(call) ?? (call.toolCallId === cutId ? undefined : errorOf(call))

const Commands = ({calls, cutId}: {calls: readonly ToolUIPart[]; cutId?: string}) => (
    <StepCode>
        {calls.map((call, at) => (
            <span key={call.toolCallId} className={at ? "mt-2.5 block" : "block"}>
                <span className="block text-foreground">{commandOf(call)}</span>
                {formatToolValue(shellOutput(call, cutId))}
            </span>
        ))}
    </StepCode>
)

const commandsText = (calls: readonly ToolUIPart[], cutId: string | undefined): string =>
    calls
        .map((call) =>
            [commandOf(call), formatToolValue(shellOutput(call, cutId))].filter(Boolean).join("\n"),
        )
        .join("\n\n")

const dataOf = (call: ToolUIPart) => {
    const error = errorOf(call)
    return {
        input: call.input,
        ...(error === undefined
            ? {result: parseStepOutput(outputOf(call))}
            : {error: unwrapToolUseError(error)}),
    }
}

/** The inside of an open step: one card, whatever the calls were. */
export const StepDetails = ({
    calls,
    display,
    checks,
    times,
}: {
    calls: readonly ToolUIPart[]
    display: ResolvedToolDisplay
    /** What each call looked at, when the row is several checks. */
    checks: readonly string[] | null
    times?: ToolTimes
}) => {
    const cutId = useContext(StoppedCallContext)?.id
    if (display.kind === "shell")
        return (
            <StepCard copy={() => commandsText(calls, cutId)}>
                <Commands calls={calls} cutId={cutId} />
            </StepCard>
        )
    const isFile = display.kind === "file"
    const data = () => (calls.length === 1 ? dataOf(calls[0]) : calls.map(dataOf))
    const copy = () => {
        const output = calls.length === 1 ? parseStepOutput(outputOf(calls[0])) : undefined
        return typeof output === "string" ? output : formatToolValue(data())
    }
    return (
        <StepCard copy={copy} json={data}>
            <div className="px-3 py-1.5">
                {checks ? (
                    <CheckResults calls={calls} checks={checks} times={times} />
                ) : calls.length > 1 ? (
                    <CallList calls={calls} isFile={isFile} />
                ) : (
                    <CallRows first call={calls[0]} isFile={isFile} />
                )}
            </div>
        </StepCard>
    )
}
