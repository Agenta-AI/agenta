import {memo, useMemo, useSyncExternalStore, type ReactNode} from "react"

import {useToolIntegrationDetail} from "@agenta/entities/gatewayTool"
import type {FileActivity} from "@agenta/entities/session"
import {driveQuickLookAtomFamily, useDriveSessionId} from "@agenta/entity-ui/drive"
import {richText, textVersionAtom, useT} from "@agenta/i18n"
import chatActivityCatalog from "@agenta/i18n/catalogs/chat.activity"
import type {ToolUIPart} from "ai"
import {useAtomValue, useSetAtom} from "jotai"

import {useAgentDisplayName} from "../../hooks/useAgentDisplayName"
import {
    approvalVerdictText,
    isNonFinalRunnerError,
    isNotHandledOutput,
    partToolName,
    stepFigure,
    type RunCut,
} from "../../model"
import {
    activityPhrase,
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

import {FileChips} from "./FileChips"
import {hasDetails, StepData, StepDetails} from "./StepDetails"
import {StepIcon, type StepApp, type StepVerdict} from "./stepIcons"
import {useStoppedCall} from "./stoppedCall"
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

/** These calls wait for the reader, so their time says nothing about the agent's work. */
const ASKS_READER: ReadonlySet<ResolvedToolDisplay["icon"]> = new Set(["ask", "connect", "secret"])

/**
 * What the reader made of the call they cut off. A Stop leaves a request unanswered; a message
 * passes over it, so it is skipped, never denied: the reader did not press Deny.
 */
const cutStatus = (status: StepStatus, display: ResolvedToolDisplay, by: RunCut): StepStatus => {
    const asked = status.kind === "needs_approval" || status.kind === "denied"
    if (by === "message") return {kind: asked ? "skipped" : "interrupted"}
    if (asked)
        return {kind: ASKS_READER.has(display.icon) ? "stopped_unanswered" : "stopped_unapproved"}
    return {kind: "stopped"}
}

/** Why a cut-off call has no result. */
const CUT_NOTES = {
    stopped: "chat.activity.stoppedNote",
    stopped_unapproved: "chat.activity.stoppedNote",
    stopped_unanswered: "chat.activity.stoppedNote",
    interrupted: "chat.activity.interruptedNote",
    skipped: "chat.activity.skippedNote",
} as const

type CutKind = keyof typeof CUT_NOTES
const isCut = (kind: StepStatus["kind"]): kind is CutKind => Object.hasOwn(CUT_NOTES, kind)

const CutNote = ({kind}: {kind: CutKind}) => {
    const t = useT(chatActivityCatalog)
    return <p className="m-0 text-label text-muted-foreground">{t(CUT_NOTES[kind])}</p>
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
    const failedWords =
        display.kind === "shell"
            ? t("chat.activity.commandFailed")
            : t("chat.activity.actionFailed", {
                  action: display.tool ?? stepPhrase(display, "running"),
              })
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
        case "stopped":
            // What it was doing; a description is a command, so it cannot follow "while".
            return richText(
                t("chat.activity.stoppedWhile", {
                    action: inSentence(activityPhrase(display, "running")),
                }),
                plain,
            )
        case "stopped_unapproved":
            return richText(t("chat.activity.stoppedBeforeApproval", {action}), plain)
        case "stopped_unanswered":
            return richText(t("chat.activity.stoppedBeforeAnswer", {action}), plain)
        case "interrupted":
            return richText(
                t("chat.activity.interruptedWhile", {
                    action: inSentence(activityPhrase(display, "running")),
                }),
                plain,
            )
        case "skipped":
            return richText(t("chat.activity.youSkipped", {action}), plain)
        case "failed":
            return status.words ?? failedWords
        case "done":
        case "running":
            return stepPhrase(display, status.kind)
        default: {
            const unreachable: never = status
            return unreachable
        }
    }
}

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

/** What a row says, and what it is built from. */
const useRow = (
    part: ToolUIPart,
    later: readonly ToolUIPart[],
    files: readonly FileActivity[],
    display: ResolvedToolDisplay,
) => {
    const t = useT(chatActivityCatalog)
    const calls = useMemo(() => [part, ...later], [part, later])
    // Several calls are at work while one of them is.
    const found = stepStatus(calls.find((call) => call.state.startsWith("input-")) ?? part, display)
    const by = useStoppedCall(calls)
    const status = by ? cutStatus(found, display, by) : found
    const checks = useMemo(() => checksOf(calls), [calls])
    const shown = severalCalls(display, calls, files, checks, (count) =>
        t("chat.activity.fileCount", {count}),
    )
    return {calls, status, checks, shown, words: useStepWords(status, shown)}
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
    /** Debug mode: the row opens to the data as JSON. */
    debug?: boolean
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
        debug = false,
        live,
        display,
        app,
    }: ToolStepProps & {display: ResolvedToolDisplay; app: StepApp | null}) => {
        const figureText = useFigureText()
        const {calls, status, checks, shown, words} = useRow(part, later, files, display)
        const many = files.length > 1

        const sessionId = useDriveSessionId()
        const openQuickLook = useSetAtom(driveQuickLookAtomFamily(sessionId ?? ""))
        const openFile = sessionId ? (path: string) => openQuickLook({path}) : null

        const rowKey = toolRowKey(part.toolCallId ?? display.raw)
        const open = useAtomValue(expandedValueAtomFamily(rowKey)) ?? false
        const setExpanded = useSetAtom(setExpandedAtom)

        const cut = isCut(status.kind) ? status.kind : null
        const opens = debug
            ? part.input !== undefined || status.kind === "failed"
            : // A call that still has to wait has nothing to show yet; a stopped one says why.
              cut !== null || (status.kind !== "deferred" && hasDetails(calls, display))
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
                // Only a tool with words for its failure shows it in red: the others are tried again.
                tone={status.kind === "failed" && status.words ? "danger" : "default"}
                end={figure ? figureText(figure) : null}
                toggle={
                    opens
                        ? {open, onToggle: () => setExpanded({key: rowKey, value: !open})}
                        : undefined
                }
                chips={many ? <FileChips files={files} onOpen={openFile} /> : null}
            >
                {debug ? (
                    <StepData call={part} />
                ) : (
                    <>
                        {cut ? <CutNote kind={cut} /> : null}
                        <StepDetails
                            calls={calls}
                            display={display}
                            checks={checks}
                            times={times}
                        />
                    </>
                )}
            </TimelineStep>
        )
    },
)
ToolStepView.displayName = "ToolStepView"

type Resolved = (display: ResolvedToolDisplay, app: StepApp | null) => ReactNode

/** Only a step that names an app reads the catalog for its name and logo. */
const WithApp = ({
    part,
    sourceKey,
    children,
}: {
    part: ToolUIPart
    sourceKey: string
    children: Resolved
}) => {
    const {integration} = useToolIntegrationDetail(sourceKey)
    const name = integration?.name
    return children(displayFor(part, {app: name}), {
        label: name ?? sourceKey,
        logo: integration?.logo ?? null,
    })
}

/** Only a step that names an agent by its slug or id reads the agent's name. */
const WithAgent = ({
    part,
    agentRef,
    children,
}: {
    part: ToolUIPart
    agentRef: string
    children: Resolved
}) => {
    const agent = useAgentDisplayName(agentRef)
    return children(displayFor(part, {agent}), null)
}

/** How a call reads: its display, with the app or the agent it names once those are known. */
const WithDisplay = ({part, children}: {part: ToolUIPart; children: Resolved}) => {
    // A skin, a language or a catalog that arrives after this row mounted has to reach it.
    const skin = useSyncExternalStore(subscribeChatSkin, getChatSkinVersion, getChatSkinVersion)
    const texts = useAtomValue(textVersionAtom)
    const base = useMemo(() => displayFor(part), [part, skin, texts])
    if (base.sourceKey)
        return <WithApp part={part} sourceKey={base.sourceKey} children={children} />
    if (base.agentRef) return <WithAgent part={part} agentRef={base.agentRef} children={children} />
    return children(base, null)
}

const Words = ({
    step,
    display,
}: {
    step: Pick<ToolStepProps, "part" | "later" | "files">
    display: ResolvedToolDisplay
}) => <>{useRow(step.part, step.later, step.files, display).words}</>

/** A step's sentence alone, the same words as its row: a turn of one step uses it as its title. */
export const ToolStepWords = (step: Pick<ToolStepProps, "part" | "later" | "files">) => (
    <WithDisplay part={step.part}>
        {(display) => <Words step={step} display={display} />}
    </WithDisplay>
)

/** A finished call never changes: the same id in the same final state is the same call, though
 * the streamed message hands over a new copy of it at each update. */
const sameCall = (a: ToolUIPart, b: ToolUIPart): boolean =>
    a === b ||
    (a.toolCallId === b.toolCallId &&
        a.state === b.state &&
        (a.state === "output-available" || a.state === "output-error"))

const sameStep = (a: ToolStepProps, b: ToolStepProps): boolean =>
    sameCall(a.part, b.part) &&
    a.later.length === b.later.length &&
    a.later.every((call, at) => sameCall(call, b.later[at])) &&
    a.files.length === b.files.length &&
    a.durationMs === b.durationMs &&
    a.times === b.times &&
    a.debug === b.debug &&
    a.live === b.live

/** One tool call of the run. */
export const ToolStep = memo(
    (step: ToolStepProps) => (
        <WithDisplay part={step.part}>
            {(display, app) => <ToolStepView {...step} display={display} app={app} />}
        </WithDisplay>
    ),
    sameStep,
)
