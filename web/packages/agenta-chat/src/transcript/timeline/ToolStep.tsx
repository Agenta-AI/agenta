import {memo, useMemo, useSyncExternalStore} from "react"

import {useToolIntegrationDetail} from "@agenta/entities/gatewayTool"
import type {FileActivity} from "@agenta/entities/session"
import {driveQuickLookAtomFamily, useDriveSessionId} from "@agenta/entity-ui/drive"
import {richText, textVersionAtom, useT} from "@agenta/i18n"
import chatActivityCatalog from "@agenta/i18n/catalogs/chat.activity"
import {formatLatency} from "@agenta/shared/utils"
import type {ToolUIPart} from "ai"
import {useAtomValue, useSetAtom} from "jotai"

import {unwrapToolUseError} from "../../assets/toolFormat"
import {useAgentDisplayName} from "../../hooks/useAgentDisplayName"
import {
    approvalVerdictText,
    fileChangeOf,
    isNonFinalRunnerError,
    isNotHandledOutput,
    partToolName,
} from "../../model"
import {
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
import {TimelineStep, type StepDot} from "./TimelineStep"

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
            return isNotHandledOutput(part.output) ? {kind: "not_shown"} : {kind: "done"}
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

const dotOf = (status: StepStatus, live: boolean): StepDot => {
    if (status.kind === "needs_approval") return "waiting"
    return status.kind === "running" && live ? "running" : "done"
}

const verdictOf = (status: StepStatus): StepVerdict | null =>
    status.kind === "done" || status.kind === "running" || status.kind === "failed"
        ? null
        : status.kind

const plain = {action: (words: string) => words}

/** The step as a sentence; a detail (a command, a file name) takes the object's place. */
const useStepWords = (status: StepStatus, display: ResolvedToolDisplay) => {
    const t = useT(chatActivityCatalog)
    const action = inSentence(display.activity.running)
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
        case "running": {
            const tense = status.kind
            if (!display.detail) return display.activity[tense]
            const frame = display.frame?.[tense]
            return frame?.includes("{{object}}")
                ? frame.replace("{{object}}", display.detail)
                : `${display.activity[tense]} ${display.detail}`
        }
        default: {
            const unreachable: never = status
            return unreachable
        }
    }
}

interface ToolStepProps {
    part: ToolUIPart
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
        files,
        durationMs,
        live,
        display,
        app,
    }: ToolStepProps & {display: ResolvedToolDisplay; app: StepApp | null}) => {
        const t = useT(chatActivityCatalog)
        const status = stepStatus(part, display)
        const words = useStepWords(status, display)
        const others = files.length > 1 ? files.length - 1 : 0

        const sessionId = useDriveSessionId()
        const openQuickLook = useSetAtom(driveQuickLookAtomFamily(sessionId ?? ""))
        const openFile = sessionId ? (path: string) => openQuickLook({path}) : null

        const rowKey = toolRowKey(part.toolCallId ?? display.raw)
        const open = useAtomValue(expandedValueAtomFamily(rowKey)) ?? false
        const setExpanded = useSetAtom(setExpandedAtom)

        const note = status.kind === "deferred" ? errorTextOf(part) : undefined
        const output = part.state === "output-available" ? part.output : undefined
        // Presence, not truthiness: a `null` result is a result.
        const hasDetails = part.input !== undefined || output !== undefined || note !== undefined
        const change = files.length === 1 ? fileChangeOf(part) : null
        const counts =
            change && change.added + change.removed > 0
                ? [change.added && `+${change.added}`, change.removed && `−${change.removed}`]
                      .filter(Boolean)
                      .join(" ")
                : null
        const end = counts ?? (durationMs === undefined ? null : formatLatency(durationMs / 1000))

        return (
            <TimelineStep
                icon={<StepIcon icon={display.icon} verdict={verdictOf(status)} app={app} />}
                words={
                    <>
                        {words}
                        {others ? t("chat.activity.andOthers", {count: others}) : null}
                    </>
                }
                dot={dotOf(status, live)}
                tone={status.kind === "failed" ? "danger" : "default"}
                end={end}
                toggle={
                    hasDetails
                        ? {open, onToggle: () => setExpanded({key: rowKey, value: !open})}
                        : undefined
                }
                chips={others ? <FileChips files={files} onOpen={openFile} /> : null}
            >
                {part.input !== undefined ? (
                    <StepPayload label={t("chat.activity.labelInput")} value={part.input} />
                ) : null}
                {note !== undefined ? (
                    <StepPayload
                        label={t("chat.activity.labelNote")}
                        value={unwrapToolUseError(note)}
                    />
                ) : output !== undefined ? (
                    <StepPayload label={t("chat.activity.labelResult")} value={output} />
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
