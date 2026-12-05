/**
 * What a change card becomes after the answer (task 26.1): one row per call. "Waiting for the
 * agent" until the tool result arrives, then "Saved as vN" with View and Revert, "You denied this
 * change", or "Not saved" with the reason (a conflict offers "Try again"). A card that waits for
 * an answer this reader cannot give shows "Only the owner can approve". The state comes from
 * `changeCallState`; this file only draws it.
 *
 * The builder's agent write tools (a schedule, a trigger, a file on another agent) get the same
 * rows; their done row names what the call made in place of a version.
 */
import {useMemo, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import chatChangeCardCatalog from "@agenta/i18n/catalogs/chat.changeCard"
import chatChangeCardStatesCatalog from "@agenta/i18n/catalogs/chat.changeCardStates"
import {canonicalClientToolName} from "@agenta/shared/clientTools"
import {asRecord} from "@agenta/shared/utils"
import {Button, Spinner} from "@agenta/ui/ui"
import {Check, LockSimple, Warning, X} from "@phosphor-icons/react"

import {useChangeVersions} from "../hooks/useChangeVersions"
import {agentCallTarget} from "../model/approvalDescribers/describeAgentChanges"
import {describeApproval} from "../model/approvalPreview"
import {
    answeredChangeCalls,
    isAgentWriteTool,
    toolOutputRecord,
    type ChangeCall,
    type ChangeCallState,
    type NotSavedReason,
} from "../model/changeCallState"

import {groupChanges} from "./ChangeSections"

type RowState = Exclude<ChangeCallState, {kind: "pending"}>

const REASON_KEY: Record<
    NotSavedReason,
    | "chat.changeCardStates.reasonConflict"
    | "chat.changeCardStates.reasonAccessDenied"
    | "chat.changeCardStates.reasonInvalidConfiguration"
    | "chat.changeCardStates.reasonNoChange"
    | "chat.changeCardStates.reasonFailed"
> = {
    conflict: "chat.changeCardStates.reasonConflict",
    access_denied: "chat.changeCardStates.reasonAccessDenied",
    invalid_configuration: "chat.changeCardStates.reasonInvalidConfiguration",
    no_change: "chat.changeCardStates.reasonNoChange",
    failed: "chat.changeCardStates.reasonFailed",
}

const Mark = ({tone, children}: {tone: "plain" | "added" | "removed"; children: ReactNode}) => (
    <span
        aria-hidden
        // A 16 px tile, radius 4 (C01 status rows).
        className={`flex size-4 shrink-0 items-center justify-center rounded ${
            tone === "added"
                ? "bg-success/10 text-success"
                : tone === "removed"
                  ? "bg-destructive/10 text-destructive"
                  : "bg-border-muted text-muted-foreground"
        }`}
    >
        {children}
    </span>
)

export interface ChangeResultRowProps {
    state: RowState
    /** What the call changed, for the saved row ("3 changes to Support triage"). */
    summary?: string
    /** The saved row's title, for a call that saved no version ("Created the schedule …"). */
    savedTitle?: string
    /** The host's words for who can answer, in place of "You can read this chat.". */
    readOnlyNote?: string | null
    /** Opens the version history on the saved version. */
    onView?: () => void
    /** Opens the revert to the version the call changed. */
    onRevert?: () => void
    /** Asks the builder to read the agent again (a conflict). */
    onTryAgain?: () => void
    /** Touch mode: the buttons keep the 44 px tap area of the card's buttons. */
    touch?: boolean
    /** The row's padding; a card that holds the row passes its own. */
    className?: string
}

export const ChangeResultRow = ({
    state,
    summary,
    savedTitle,
    readOnlyNote,
    onView,
    onRevert,
    onTryAgain,
    touch = false,
    className = "px-3 py-2",
}: ChangeResultRowProps) => {
    const t = useT(chatChangeCardStatesCatalog)
    const tChange = useT(chatChangeCardCatalog)
    const touchCls = touch
        ? "relative after:absolute after:-inset-x-1 after:-inset-y-2 after:content-['']"
        : ""
    let mark: ReactNode
    let title: string
    let detail: string | undefined
    let actions: ReactNode = null
    switch (state.kind) {
        case "waiting":
            mark = (
                <Mark tone="plain">
                    <Spinner className="size-3" />
                </Mark>
            )
            title = t("chat.changeCardStates.waiting")
            detail = t("chat.changeCardStates.answerSaved")
            break
        case "saved":
            mark = (
                <Mark tone="added">
                    <Check size={12} />
                </Mark>
            )
            title =
                savedTitle ??
                (state.version
                    ? tChange("chat.changeCard.savedAs", {version: state.version})
                    : t("chat.changeCardStates.saved"))
            detail = summary
            actions = (
                <>
                    {onView ? (
                        <Button
                            variant="ghost"
                            size="compact"
                            className={touchCls}
                            onClick={onView}
                        >
                            {t("chat.changeCardStates.view")}
                        </Button>
                    ) : null}
                    {onRevert ? (
                        <Button
                            variant="ghost"
                            size="compact"
                            className={touchCls}
                            onClick={onRevert}
                        >
                            {t("chat.changeCardStates.revert")}
                        </Button>
                    ) : null}
                </>
            )
            break
        case "denied":
            mark = (
                <Mark tone="plain">
                    <X size={12} />
                </Mark>
            )
            title = t("chat.changeCardStates.denied")
            detail = t("chat.changeCardStates.nothingSaved")
            break
        case "not_saved":
            mark = (
                <Mark tone="removed">
                    <Warning size={12} />
                </Mark>
            )
            title = t("chat.changeCardStates.notSaved")
            detail = t(REASON_KEY[state.reason])
            actions =
                state.reason === "conflict" && onTryAgain ? (
                    <Button
                        variant="outline"
                        size="compact"
                        className={touchCls}
                        onClick={onTryAgain}
                    >
                        {t("chat.changeCardStates.tryAgain")}
                    </Button>
                ) : null
            break
        case "read_only":
            mark = (
                <Mark tone="plain">
                    <LockSimple size={12} />
                </Mark>
            )
            title = t("chat.changeCardStates.readOnly")
            detail = readOnlyNote || t("chat.changeCardStates.readOnlyDetail")
            break
    }
    return (
        <ResultRowFrame
            mark={mark}
            title={title}
            detail={detail}
            actions={actions}
            className={className}
            testId={`change-result-${state.kind === "not_saved" ? state.reason : state.kind}`}
            status={state.kind === "waiting"}
        />
    )
}

/** The layout every result row shares: the mark, the text lines, the buttons. */
const ResultRowFrame = ({
    mark,
    title,
    detail,
    actions,
    className,
    testId,
    status = false,
}: {
    mark: ReactNode
    title: string
    detail?: string
    actions: ReactNode
    className: string
    testId: string
    status?: boolean
}) => (
    <div
        className={`flex min-w-0 items-center gap-2 ${className}`}
        data-testid={testId}
        {...(status ? {role: "status", "aria-live": "polite" as const} : {})}
    >
        {mark}
        <div className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-label font-medium text-foreground">{title}</span>
            {detail ? (
                <span className="truncate text-meta text-muted-foreground" title={detail}>
                    {detail}
                </span>
            ) : null}
        </div>
        {actions ? <div className="flex shrink-0 items-center gap-1">{actions}</div> : null}
    </div>
)

/** The call's request title: its one change, or "{N} changes to {agent}". */
const useChangeCallSummary = (call: Pick<ChangeCall, "toolName" | "input">) => {
    const tChange = useT(chatChangeCardCatalog)
    const tStates = useT(chatChangeCardStatesCatalog)
    // Not memoized: the describers translate with the active language, which can change.
    const preview = describeApproval({
        approvalId: "",
        toolName: call.toolName,
        input: call.input,
    })
    const blocks = groupChanges(preview.changes ?? [])
    // The call may name the agent by its id: the name comes from the base revision's agent.
    const agentName = useChangeVersions(preview.base).agentName ?? preview.agentName
    if (preview.header) return preview.header.title
    if (blocks.length === 1) return blocks[0].title
    if (!blocks.length) return undefined
    return agentName
        ? tChange("chat.changeCard.changesTo", {count: blocks.length, agent: agentName})
        : tStates("chat.changeCardStates.changesCount", {count: blocks.length})
}

const stringField = (value: unknown, field: string): string | undefined => {
    const found = asRecord(value)?.[field]
    return typeof found === "string" && found.trim() ? found.trim() : undefined
}

/** The done row of an agent write tool, from its result: what it made, and the agent. A name the
 * result does not carry comes from the call, as the approval card words it. */
const useAgentWriteRow = (
    call: Pick<ChangeCall, "toolName" | "input" | "output">,
): {title: string; agent?: string} | null => {
    const t = useT(chatChangeCardStatesCatalog)
    if (!isAgentWriteTool(call.toolName)) return null
    const result = toolOutputRecord(call.output)
    const agent = stringField(result?.agent, "name")
    const tool = canonicalClientToolName(call.toolName)
    if (tool === "write_agent_file") {
        const path = stringField(result, "path") ?? stringField(call.input, "path") ?? ""
        return {title: t("chat.changeCardStates.wroteFile", {path}), agent}
    }
    const made = tool === "create_agent_schedule" ? result?.schedule : result?.subscription
    const name =
        stringField(made, "name") ??
        stringField(call.input, "name") ??
        stringField(asRecord(call.input)?.data, "event_key") ??
        ""
    return {
        title:
            tool === "create_agent_schedule"
                ? t("chat.changeCardStates.createdSchedule", {name})
                : t("chat.changeCardStates.createdTrigger", {name}),
        agent,
    }
}

/** A version of an agent, as the version history opens it. */
export interface ChangeVersionRef {
    workflowId: string
    revisionId: string
}

/** What a host does from a result row. Each one is optional: a missing one hides its button. */
export interface ChangeResultActions {
    /** Show the saved version. */
    onView?: (version: ChangeVersionRef) => void
    /** Go back to the version the call changed. */
    onRevert?: (version: ChangeVersionRef) => void
    /** Ask the builder to read the agent again. */
    onTryAgain?: () => void
}

const CallRow = ({
    call,
    actions,
    touch,
}: {
    call: ChangeCall
    actions?: ChangeResultActions
    touch?: boolean
}) => {
    const summary = useChangeCallSummary(call)
    const written = useAgentWriteRow(call)
    const {onView, onRevert, onTryAgain} = actions ?? {}
    const saved = call.state.kind === "saved" ? call.state : null
    const workflowId = saved?.workflowId
    const viewed =
        workflowId && saved.revisionId ? {workflowId, revisionId: saved.revisionId} : null
    const base =
        workflowId && call.baseRevisionId ? {workflowId, revisionId: call.baseRevisionId} : null
    return (
        <ChangeResultRow
            state={call.state as RowState}
            summary={written ? written.agent : summary}
            savedTitle={written?.title}
            touch={touch}
            onView={viewed && onView ? () => onView(viewed) : undefined}
            onRevert={base && onRevert ? () => onRevert(base) : undefined}
            onTryAgain={onTryAgain}
        />
    )
}

/**
 * The result rows of one message's change calls, in message order: each call keeps its own row,
 * also when several calls were answered with one "Approve all". A call that still waits for an
 * answer has no row (the approval dock shows its card).
 */
export const ChangeResultRows = ({
    parts,
    actions,
    finished = false,
    touch = false,
    className = "border border-solid border-border-muted bg-background",
}: {
    parts: readonly unknown[] | undefined
    actions?: ChangeResultActions
    /** The turn is over: a call with no result by now has no row. */
    finished?: boolean
    touch?: boolean
    className?: string
}) => {
    const calls = useMemo(() => answeredChangeCalls(parts ?? [], {finished}), [parts, finished])
    if (!calls.length) return null
    // "Try again" only where the builder did not recover: a later call of the turn that saved the
    // same agent has already made the change on the new version.
    const recovered = (index: number) => {
        const agent = agentCallTarget(calls[index].input)
        return calls
            .slice(index + 1)
            .some((later) => later.state.kind === "saved" && agentCallTarget(later.input) === agent)
    }
    return (
        <div
            // One stacked status card (C01): rows split by a hairline.
            className={`flex min-w-0 flex-col divide-y divide-solid divide-border-muted rounded-lg py-1 ${className}`}
            data-testid="change-results"
        >
            {calls.map((call, index) => (
                <CallRow
                    key={call.toolCallId || index}
                    call={call}
                    actions={recovered(index) ? {...actions, onTryAgain: undefined} : actions}
                    touch={touch}
                />
            ))}
        </div>
    )
}
