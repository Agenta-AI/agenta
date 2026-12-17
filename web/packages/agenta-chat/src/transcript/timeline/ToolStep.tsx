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
import {
    approvalVerdictText,
    isNonFinalRunnerError,
    isNotHandledOutput,
    partToolName,
    stepFigure,
} from "../../model"
import {
    getChatSkinVersion,
    checksPhrase,
    inSentence,
    resolveToolDisplay,
    stepPhrase,
    subscribeChatSkin,
    type ResolvedToolDisplay,
} from "../../skin"
import {expandedValueAtomFamily, setExpandedAtom, toolRowKey} from "../../state"
import type {ToolTimes} from "../host"

import {CheckResults} from "./CheckResults"
import {FileChips} from "./FileChips"
import {StepIcon, type StepApp, type StepVerdict} from "./stepIcons"
import {StepPayload} from "./StepPayload"
import {TimelineStep, type DotState} from "./TimelineStep"
import {useFigureText} from "./useFigureText"

type StepStatus =
    | {kind: "done"}
    | {kind: "running"}
    /** No words of its own: the row says which action failed. */
    | {kind: "failed"; words?: string}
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
            return {kind: "failed", words: display.activity.failed}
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
            return t("chat.activity.cannotShow")
        case "failed":
            return status.words ?? t("chat.activity.actionFailed", {action: running})
        case "done":
        case "running":
            return stepPhrase(display, status.kind)
        default: {
            const unreachable: never = status
            return unreachable
        }
    }
}

/** These calls wait for the reader, so their time says nothing about the agent's work. */
const ASKS_READER: ReadonlySet<ResolvedToolDisplay["icon"]> = new Set(["ask", "connect", "secret"])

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

/** What each check of a row looked at; null when the row is not several checks. */
const checksOf = (calls: readonly ToolUIPart[]): string[] | null => {
    if (calls.length < 2) return null
    const checks = calls.flatMap((call) => displayFor(call).check ?? [])
    return checks.length === calls.length ? checks : null
}

/** One row for several calls names their files, names what they checked, or counts them. */
const severalCalls = (
    display: ResolvedToolDisplay,
    calls: readonly ToolUIPart[],
    files: readonly FileActivity[],
    checks: readonly string[] | null,
    fileCount: (count: number) => string,
): ResolvedToolDisplay => {
    if (checks) {
        const kinds = [...new Set(checks)]
        // Checks of one kind keep their own words and icon.
        if (kinds.length === 1) return display
        return {...display, activity: checksPhrase(kinds), detail: undefined, icon: "file-search"}
    }
    if (files.length > 1) return {...display, detail: fileCount(files.length)}
    if (files.length || calls.length === 1) return display
    return {
        ...display,
        activity: display.counted(calls.length),
        detail: undefined,
        description: undefined,
    }
}

const commandOf = ({input}: ToolUIPart): string | null =>
    typeof input === "object" && input !== null && "command" in input
        ? typeof input.command === "string"
            ? input.command
            : null
        : null

/** What every call of the row was given, or returned: text one after the other, else a list. */
const together = (values: readonly unknown[], between: string): unknown => {
    if (values.length === 1) return values[0]
    return values.every((value) => typeof value === "string") ? values.join(between) : values
}

interface ToolStepProps {
    part: ToolUIPart
    /** The calls that read as this same step. */
    later: readonly ToolUIPart[]
    /** Files this step wrote; several writes in a row are one step. */
    files: readonly FileActivity[]
    /** How long the call took, when a trace recorded it. */
    durationMs?: number
    /** The time of each call, for a row that tells them apart. */
    times?: ToolTimes
    /** The run goes on, so a call with no result yet is at work. */
    live: boolean
}

const ToolStepView = memo(
    ({
        part,
        later,
        files,
        durationMs,
        times,
        live,
        display,
        app,
    }: ToolStepProps & {display: ResolvedToolDisplay; app: StepApp | null}) => {
        const t = useT(chatActivityCatalog)
        const figureText = useFigureText()
        const calls = useMemo(() => [part, ...later], [part, later])
        // Several calls are at work while one of them is.
        const status = stepStatus(
            calls.find((call) => call.state.startsWith("input-")) ?? part,
            display,
        )
        const many = files.length > 1
        const checks = useMemo(() => checksOf(calls), [calls])
        const shown = severalCalls(display, calls, files, checks, (count) =>
            t("chat.activity.fileCount", {count}),
        )
        const words = useStepWords(status, shown)

        const sessionId = useDriveSessionId()
        const openQuickLook = useSetAtom(driveQuickLookAtomFamily(sessionId ?? ""))
        const openFile = sessionId ? (path: string) => openQuickLook({path}) : null

        const rowKey = toolRowKey(part.toolCallId ?? display.raw)
        const open = useAtomValue(expandedValueAtomFamily(rowKey)) ?? false
        const setExpanded = useSetAtom(setExpandedAtom)

        const hasInput = part.input !== undefined
        const input = together(
            calls.map((call) =>
                display.kind === "shell" ? (commandOf(call) ?? call.input) : call.input,
            ),
            "\n",
        )
        const results = calls.flatMap((call) =>
            call.state === "output-available" ? [call.output] : [],
        )
        const failure = status.kind === "failed" ? errorTextOf(part) : undefined
        // A call that still has to wait has nothing to show yet.
        const hasDetails =
            status.kind !== "deferred" && (hasInput || results.length > 0 || failure !== undefined)
        const settled =
            status.kind === "done" || status.kind === "approved" || status.kind === "failed"
        const figure =
            settled && !checks
                ? stepFigure(calls, ASKS_READER.has(display.icon) ? undefined : durationMs)
                : null

        return (
            <TimelineStep
                icon={<StepIcon icon={shown.icon} verdict={verdictOf(status)} app={app} />}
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
                {checks ? (
                    <CheckResults calls={calls} checks={checks} times={times} />
                ) : (
                    <>
                        {hasInput ? (
                            <StepPayload label={t("chat.activity.labelInput")} value={input} />
                        ) : null}
                        {failure !== undefined ? (
                            <StepPayload
                                label={t("chat.activity.labelNote")}
                                value={unwrapToolUseError(failure)}
                            />
                        ) : results.length ? (
                            <StepPayload
                                label={t("chat.activity.labelResult")}
                                value={together(results, "\n\n")}
                            />
                        ) : null}
                    </>
                )}
            </TimelineStep>
        )
    },
)
ToolStepView.displayName = "ToolStepView"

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
