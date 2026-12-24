import type {ReactNode} from "react"

import {useIntegrationIdentity} from "@agenta/entity-ui/clientTools"
import type {ToolUIPart} from "ai"
import {useAtomValue, useSetAtom} from "jotai"

import {clientWait, partToolName, type TurnWait} from "../../model"
import {canonicalToolName, resolveToolDisplay, type ResolvedToolDisplay} from "../../skin"
import {expandedValueAtomFamily, setExpandedAtom, toolRowKey} from "../../state"
import {useSignalText} from "../useSignalText"

import {AnswersStep} from "./AnswersStep"
import {StepData} from "./StepDetails"
import {StepIcon} from "./stepIcons"
import {TimelineStep} from "./TimelineStep"

const AppIcon = ({sourceKey, display}: {sourceKey: string; display: ResolvedToolDisplay}) => (
    <StepIcon icon={display.icon} app={useIntegrationIdentity(sourceKey)} />
)

const WaitWords = ({wait}: {wait: TurnWait}) => useSignalText({kind: "wait", wait}).text

/** A call the reader fulfils in the browser (a connection, a secret, a question). */
export const ClientStep = ({
    part,
    debug = false,
    render,
}: {
    part: ToolUIPart
    /** Debug mode: a settled call opens to its data as JSON. */
    debug?: boolean
    /** The call's own row; absent on a host that only reads. */
    render?: (part: ToolUIPart) => ReactNode
}) => {
    const key = toolRowKey(part.toolCallId)
    const open = useAtomValue(expandedValueAtomFamily(key)) ?? false
    const setExpanded = useSetAtom(setExpandedAtom)
    const name = partToolName(part)
    if (canonicalToolName(name) === "request_input")
        return <AnswersStep part={part} debug={debug} />
    const display = resolveToolDisplay(name, part.input)
    const settled = part.state.startsWith("output-")
    const row = render?.(part)
    // Until it settles the row has the reader's own buttons.
    const opens = debug && settled
    const wait = settled ? null : clientWait(part)
    return (
        <TimelineStep
            icon={
                display.sourceKey ? (
                    <AppIcon sourceKey={display.sourceKey} display={display} />
                ) : (
                    <StepIcon icon={display.icon} />
                )
            }
            words={
                row ??
                (wait ? (
                    <WaitWords wait={wait} />
                ) : settled ? (
                    display.activity.done
                ) : (
                    display.activity.running
                ))
            }
            wide={Boolean(row) && !opens}
            dot={settled ? "done" : "waiting"}
            toggle={opens ? {open, onToggle: () => setExpanded({key, value: !open})} : undefined}
        >
            <StepData call={part} />
        </TimelineStep>
    )
}
