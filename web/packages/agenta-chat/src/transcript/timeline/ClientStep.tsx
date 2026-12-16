import type {ReactNode} from "react"

import {useIntegrationIdentity} from "@agenta/entity-ui/clientTools"
import type {ToolUIPart} from "ai"

import {partToolName} from "../../model"
import {canonicalToolName, resolveToolDisplay, type ResolvedToolDisplay} from "../../skin"

import {AnswersStep} from "./AnswersStep"
import {StepIcon} from "./stepIcons"
import {TimelineStep} from "./TimelineStep"

const AppIcon = ({sourceKey, display}: {sourceKey: string; display: ResolvedToolDisplay}) => (
    <StepIcon icon={display.icon} app={useIntegrationIdentity(sourceKey)} />
)

/** A call the reader fulfils in the browser (a connection, a secret, a question). */
export const ClientStep = ({
    part,
    render,
}: {
    part: ToolUIPart
    /** The call's own row; absent on a host that only reads. */
    render?: (part: ToolUIPart) => ReactNode
}) => {
    const name = partToolName(part)
    if (canonicalToolName(name) === "request_input") return <AnswersStep part={part} />
    const display = resolveToolDisplay(name, part.input)
    const settled = part.state.startsWith("output-")
    const row = render?.(part)
    return (
        <TimelineStep
            icon={
                display.sourceKey ? (
                    <AppIcon sourceKey={display.sourceKey} display={display} />
                ) : (
                    <StepIcon icon={display.icon} />
                )
            }
            words={row ?? (settled ? display.activity.done : display.activity.running)}
            wide={Boolean(row)}
            dot={settled ? "done" : "waiting"}
        />
    )
}
