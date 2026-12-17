import {memo, useMemo, useSyncExternalStore} from "react"

import {useToolIntegrationDetail} from "@agenta/entities/gatewayTool"
import type {FileActivity} from "@agenta/entities/session"
import {driveQuickLookAtomFamily, useDriveSessionId} from "@agenta/entity-ui/drive"
import {richText, textVersionAtom, useT} from "@agenta/i18n"
import chatActivityCatalog from "@agenta/i18n/catalogs/chat.activity"
import type {ToolUIPart} from "ai"
import {useAtomValue, useSetAtom} from "jotai"

import {unwrapToolUseError} from "../../assets/toolFormat"
import {useAgentDisplayName} from "../../hooks/useAgentDisplayName"
import {formatStepTime} from "../../hooks/useTurnClock"
import {
    approvalVerdictText,
    isNonFinalRunnerError,
    isNotHandledOutput,
    partToolName,
    stepFigure,
    type StepFigure,
} from "../../model"
import {
    activityPhrase,
    getChatSkinVersion,
    inSentence,
    resolveToolDisplay,
    subscribeChatSkin,
    type ResolvedToolDisplay,
} from "../../skin"
import {expandedValueAtomFamily, setExpandedAtom, toolRowKey} from "../../state"

import {FileChips} from "./FileChips"
import {StepIcon, type StepApp, type StepVerdict} from "./stepIcons"
import {StepPayload} from "./StepPayload"
import {TimelineStep, type DotState} from "./TimelineStep"

type StepStatus =
    | {kind: "done"}
    | {kind: "running"}
    | {kind: "failed"; words: string}
    | {kind: StepVerdict}

const errorTextOf = (part: ToolUIPart): string | undefined =>
    part.state === "output-error" ? part.errorText : undefined

const stepStatus = (part: ToolUIPart, display: ResolvedToolDisplay): StepStatus => {
    switch (part.state) {
        case "approval-requested":
            return {kind: "needs_approval"}
        case "output-denied":
            return {kind: "denied"}
        case "approval-responded": {
            const verdict = approvalVerdictText(part)
            if (verdict === "approved") return {kind: "approved"}
            return {kind: verdict === "denied" ? "denied" : "answered"}
        }
        case "output-error":
            if (isNonFinalRunnerError(errorTextOf(part))) return {kind: "deferred"}
            // A tool that words its failure shows it; any other keeps its plain row.
            return display.activity.failed
                ? {kind: "failed", words: display.activity.failed}
                : {kind: "done"}
        case "output-available":
            if (isNotHandledOutput(part.output)) return {kind: "not_shown"}
            return part.approval ? {kind: "approved"} : {kind: "done"}
        case "input-streaming":
            return {kind: "queued"}
        case "input-available":
            return {kind: "running"}
        default: {
            const unreachable: never = part
            return unreachable
        }
    }
}

const dotOf = (status: StepStatus, live: boolean): DotState => {
    if (status.kind === "needs_approval") return "waiting"
    return status.kind === "running" && live ? "running" : "done"
}

const verdictOf = (status: StepStatus): StepVerdict | null =>
    status.kind === "done" || status.kind === "running" || status.kind === "failed"
        ? null
        : status.kind

const plain = {action: (words: string) => words}

/** The step as a sentence. */
const useStepWords = (status: StepStatus, display: ResolvedToolDisplay) => {
    const t = useT(chatActivityCatalog)
    const running = display.activity.running
    // Without a sentence of its own the call shows its name, which keeps its capital.
    const action = running === display.label ? running : inSentence(running)
    switch (status.kind) {
        case "needs_approval":
            return richText(t("chat.activity.needsApprovalFor", {action}), plain)
        case "approved":
            return richText(t("chat.activity.youApproved", {action}), plain)
        case "denied":
            return richText(t("chat.activity.youDenied", {action}), plain)
        case "answered":
            return richText(t("chat.activity.youAnswered", {action}), plain)
        case "queued":
            return t("chat.activity.queued", {action: display.label})
        case "deferred":
            return t("chat.activity.runsAfterApproval", {action: display.label})
        case "not_shown":
            return t("chat.activity.cannotShow", {tool: display.label})
        case "failed":
            return status.words
        case "done":
        case "running":
            return activityPhrase(display, status.kind)
        default: {
            const unreachable: never = status
            return unreachable
        }
    }
}

const useFigureText = () => {
    const t = useT(chatActivityCatalog)
    return (figure: StepFigure): string => {
        switch (figure.kind) {
            case "lines":
                return [figure.added && `+${figure.added}`, figure.removed && `−${figure.removed}`]
                    .filter(Boolean)
                    .join(" ")
            case "results":
                return t("chat.activity.resultCount", {count: figure.count})
            case "time":
                return formatStepTime(figure.ms)
            default: {
                const unreachable: never = figure
                return unreachable
            }
        }
    }
}

/** These calls wait for the reader, so their time says nothing about the agent's work. */
const ASKS_READER: ReadonlySet<ResolvedToolDisplay["icon"]> = new Set(["ask", "connect", "secret"])

interface ToolStepProps {
    part: ToolUIPart
    /** The writes that read as this same step. */
    later: readonly ToolUIPart[]
    /** Files this step wrote; several writes in a row are one step. */
    files: readonly FileActivity[]
    /** How long the call took, when a trace recorded it. */
    durationMs?: number
    /** The run goes on, so a call with no result yet is at work. */
    live: boolean
}

const ToolStepView = memo(
    ({
        part,
        later,
        files,
        durationMs,
        live,
        display,
        app,
    }: ToolStepProps & {display: ResolvedToolDisplay; app: StepApp | null}) => {
        const t = useT(chatActivityCatalog)
        const figureText = useFigureText()
        const status = stepStatus(part, display)
        const many = files.length > 1
        const words = useStepWords(
            status,
            many
                ? {...display, detail: t("chat.activity.fileCount", {count: files.length})}
                : display,
        )

        const sessionId = useDriveSessionId()
        const openQuickLook = useSetAtom(driveQuickLookAtomFamily(sessionId ?? ""))
        const openFile = sessionId ? (path: string) => openQuickLook({path}) : null

        const rowKey = toolRowKey(part.toolCallId ?? display.raw)
        const open = useAtomValue(expandedValueAtomFamily(rowKey)) ?? false
        const setExpanded = useSetAtom(setExpandedAtom)

        const note = status.kind === "deferred" ? errorTextOf(part) : undefined
        const output = part.state === "output-available" ? part.output : undefined
        // One box lists what every folded call was given, the other what each one returned.
        const input = later.length ? [part, ...later].map((call) => call.input) : part.input
        const result = later.length
            ? [part, ...later].map((call) =>
                  call.state === "output-available" ? call.output : null,
              )
            : output
        // Presence, not truthiness: a `null` result is a result.
        const hasDetails = part.input !== undefined || output !== undefined || note !== undefined
        const settled =
            status.kind === "done" || status.kind === "approved" || status.kind === "failed"
        const figure = settled
            ? stepFigure([part, ...later], ASKS_READER.has(display.icon) ? undefined : durationMs)
            : null

        return (
            <TimelineStep
                icon={<StepIcon icon={display.icon} verdict={verdictOf(status)} app={app} />}
                words={words}
                dot={dotOf(status, live)}
                tone={status.kind === "failed" ? "danger" : "default"}
                end={figure ? figureText(figure) : null}
                toggle={
                    hasDetails
                        ? {open, onToggle: () => setExpanded({key: rowKey, value: !open})}
                        : undefined
                }
                chips={many ? <FileChips files={files} onOpen={openFile} /> : null}
            >
                {part.input !== undefined ? (
                    <StepPayload label={t("chat.activity.labelInput")} value={input} />
                ) : null}
                {note !== undefined ? (
                    <StepPayload
                        label={t("chat.activity.labelNote")}
                        value={unwrapToolUseError(note)}
                    />
                ) : output !== undefined ? (
                    <StepPayload label={t("chat.activity.labelResult")} value={result} />
                ) : null}
            </TimelineStep>
        )
    },
)
ToolStepView.displayName = "ToolStepView"

const displayFor = (
    part: ToolUIPart,
    names: {app?: string; agent?: string} = {},
): ResolvedToolDisplay =>
    resolveToolDisplay(
        partToolName(part),
        part.input,
        names.app,
        part.state === "output-available" ? part.output : undefined,
        names.agent,
    )

/** Only a step that names an app reads the catalog for its name and logo. */
const AppToolStep = ({sourceKey, ...step}: ToolStepProps & {sourceKey: string}) => {
    const {integration} = useToolIntegrationDetail(sourceKey)
    const name = integration?.name
    const display = displayFor(step.part, {app: name})
    return (
        <ToolStepView
            {...step}
            display={display}
            app={{label: name ?? sourceKey, logo: integration?.logo ?? null}}
        />
    )
}

/** Only a step that names an agent by its slug or id reads the agent's name. */
const AgentToolStep = ({agentRef, ...step}: ToolStepProps & {agentRef: string}) => {
    const agent = useAgentDisplayName(agentRef)
    return <ToolStepView {...step} display={displayFor(step.part, {agent})} app={null} />
}

/** One tool call of the run. */
export const ToolStep = (step: ToolStepProps) => {
    // A skin, a language or a catalog that arrives after this row mounted has to reach it.
    const skin = useSyncExternalStore(subscribeChatSkin, getChatSkinVersion, getChatSkinVersion)
    const texts = useAtomValue(textVersionAtom)
    const base = useMemo(() => displayFor(step.part), [step.part, skin, texts])
    if (base.sourceKey) return <AppToolStep {...step} sourceKey={base.sourceKey} />
    if (base.agentRef) return <AgentToolStep {...step} agentRef={base.agentRef} />
    return <ToolStepView {...step} display={base} app={null} />
}
