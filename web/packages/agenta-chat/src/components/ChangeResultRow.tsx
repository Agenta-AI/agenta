/**
 * What a change card becomes after the answer (task 26.1): one quiet line per call. "Saving" until
 * the tool result arrives, then "Created" or "Updated" with the agent's name and what changed,
 * "Denied", or "Not saved" with the reason (a conflict offers "Try again"). A saved line opens in
 * place to list its changes, with View and Revert. A card that waits for an answer this reader
 * cannot give shows "Only the owner can approve". The state comes from `changeCallState`; this
 * file only draws it.
 *
 * The builder's agent write tools (a schedule, a trigger, a file on another agent) get the same
 * lines; their done line names what the call made.
 */
import {useId, useMemo, useState, type CSSProperties, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import chatChangeCardCatalog from "@agenta/i18n/catalogs/chat.changeCard"
import chatChangeCardStatesCatalog from "@agenta/i18n/catalogs/chat.changeCardStates"
import {AgentGlyph, useAgentIconChrome} from "@agenta/entity-ui/agent"
import {canonicalClientToolName} from "@agenta/shared/clientTools"
import {asRecord} from "@agenta/shared/utils"
import {IconTile} from "@agenta/ui/composed"
import {HeightCollapse} from "@agenta/ui/layout"
import {Button, HoverCard, HoverCardContent, HoverCardTrigger, Spinner} from "@agenta/ui/ui"
import {
    CalendarBlank,
    CaretRight,
    Check,
    FileText,
    Lightning,
    LockSimple,
    Robot,
    Warning,
    X,
} from "@phosphor-icons/react"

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

import {blockLabel, blockSummary, groupChanges} from "./ChangeSections"
import {useRegisterResultMention} from "./resultMentions"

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

/** The 20 px Mark at the start of a line: the state's icon. */
const LineIcon = ({tone = "plain", children}: {tone?: "plain" | "danger"; children: ReactNode}) => (
    <IconTile size={20} aria-hidden className={tone === "danger" ? "text-destructive" : undefined}>
        {children}
    </IconTile>
)

/** One change of a saved line's detail: its label and a few words on what it does. */
export interface ResultChange {
    label: string
    summary?: string
}

const TOUCH_AREA = "relative after:absolute after:-inset-x-1 after:-inset-y-2 after:content-['']"

/**
 * The one layout every result line shares: the icon, the verb, the name, a short summary, and on
 * the right the line's own action or the caret of its detail.
 */
const ResultLine = ({
    icon,
    verb,
    name,
    summary,
    summaryTone = "muted",
    trailing,
    detail,
    testId,
    status = false,
    className = "",
}: {
    icon: ReactNode
    /** The state in a word or two ("Created", "Not saved"), or the whole title when there is no name. */
    verb: string
    name?: string
    summary?: string
    summaryTone?: "muted" | "danger"
    /** An action that sits on the line itself ("Try again"). */
    trailing?: ReactNode
    /** What opens under the line; the line gets a caret on the right. */
    detail?: ReactNode
    testId: string
    status?: boolean
    className?: string
}) => {
    const [open, setOpen] = useState(false)
    const detailId = useId()
    const text = (
        <>
            {icon}
            <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
                <span
                    className={`shrink-0 text-label ${name ? "text-muted-foreground" : "text-foreground"}`}
                >
                    {verb}
                </span>
                {name ? (
                    <span className="min-w-0 shrink truncate text-label text-foreground">
                        {name}
                    </span>
                ) : null}
                {summary ? (
                    <span
                        className={`min-w-0 flex-1 truncate text-meta ${
                            summaryTone === "danger" ? "text-destructive" : "text-muted-foreground"
                        }`}
                        title={summary}
                    >
                        {summary}
                    </span>
                ) : null}
            </span>
        </>
    )
    return (
        <div
            className={`flex min-w-0 flex-col ${className}`}
            data-testid={testId}
            {...(status ? {role: "status", "aria-live": "polite" as const} : {})}
        >
            <div className="flex min-w-0 items-center gap-2">
                {detail ? (
                    <button
                        type="button"
                        onClick={() => setOpen((value) => !value)}
                        aria-expanded={open}
                        aria-controls={detailId}
                        className="-mx-2 flex min-h-control-sm min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md border-0 bg-transparent px-2 text-left hover:bg-accent"
                    >
                        {text}
                        <CaretRight
                            size={12}
                            aria-hidden
                            className={`shrink-0 text-muted-foreground transition-transform ${
                                open ? "rotate-90" : ""
                            }`}
                        />
                    </button>
                ) : (
                    <div className="flex min-h-control-sm min-w-0 flex-1 items-center gap-2">
                        {text}
                    </div>
                )}
                {trailing ? (
                    <div className="flex shrink-0 items-center gap-1">{trailing}</div>
                ) : null}
            </div>
            {detail ? (
                <HeightCollapse open={open}>
                    <div id={detailId}>{detail}</div>
                </HeightCollapse>
            ) : null}
        </div>
    )
}

/**
 * The opened part of a line: its changes, then its actions. A guide line drops from the icon's
 * center, and the text sits on the verb's start, so the detail reads as part of the line.
 */
const SavedDetail = ({
    changes,
    actions,
}: {
    changes: readonly ResultChange[]
    actions: ReactNode
}) => (
    <div className="relative flex min-w-0 items-start gap-2 pb-1 pl-7 pt-0.5 before:absolute before:inset-y-0 before:left-2.5 before:w-px before:bg-border-muted before:content-['']">
        {changes.length ? (
            <ul className="m-0 flex min-w-0 flex-1 list-none flex-col gap-0.5 p-0">
                {changes.map((change, index) => (
                    <li
                        key={`${change.label}-${index}`}
                        className="flex min-w-0 items-baseline gap-1.5 text-meta leading-5"
                    >
                        <span className="shrink-0 text-foreground">{change.label}</span>
                        {change.summary ? (
                            <span
                                className="min-w-0 truncate text-muted-foreground"
                                title={change.summary}
                            >
                                {change.summary}
                            </span>
                        ) : null}
                    </li>
                ))}
            </ul>
        ) : null}
        {actions ? <div className="ml-auto flex shrink-0 items-center gap-1">{actions}</div> : null}
    </div>
)

/**
 * A result named in the answer (R2): the words the answer wrote, on a quiet fill, with the result's
 * icon. It opens the receipt in a popover.
 */
const PILL =
    "mx-0.5 inline-flex h-5.5 max-w-full cursor-pointer items-center gap-1 rounded-sm border-0 px-1.5 align-[-0.25em] font-[inherit] text-label font-medium outline-none transition-[background-color,filter] [&_svg]:shrink-0"
const PILL_NEUTRAL =
    "bg-secondary text-foreground hover:bg-accent focus-visible:bg-accent aria-expanded:bg-accent [&>svg:not([class*='text-'])]:text-muted-foreground"
const PILL_TINTED =
    "hover:brightness-95 focus-visible:brightness-95 aria-expanded:brightness-95 dark:hover:brightness-125 dark:focus-visible:brightness-125 dark:aria-expanded:brightness-125"

const ResultPill = ({
    icon,
    text,
    label,
    tint,
    onOpen,
    children,
}: {
    icon: ReactNode
    text: ReactNode
    /** The receipt's name for assistive tech ("Created Design Audit Greeter"). */
    label: string
    /** The agent's own colours: the chip takes them in place of the neutral fill. */
    tint?: {className: string; style?: CSSProperties}
    /** What a click opens (the saved version, the session). Without it a click shows the receipt. */
    onOpen?: () => void
    children: ReactNode
}) => {
    // Hover (or keyboard focus) shows the receipt; a click opens the result itself.
    const [open, setOpen] = useState(false)
    return (
        <HoverCard open={open} onOpenChange={setOpen} openDelay={250} closeDelay={150}>
            <HoverCardTrigger asChild>
                <button
                    type="button"
                    data-testid="change-result-pill"
                    aria-expanded={open}
                    className={`${PILL} ${tint ? `${tint.className} ${PILL_TINTED}` : PILL_NEUTRAL}`}
                    style={tint?.style}
                    onClick={() => {
                        if (!onOpen) return setOpen((now) => !now)
                        setOpen(false)
                        onOpen()
                    }}
                >
                    {icon}
                    <span className="min-w-0 truncate">{text}</span>
                </button>
            </HoverCardTrigger>
            <HoverCardContent
                aria-label={label}
                align="start"
                className="w-80 max-w-[calc(100vw-2rem)] overflow-hidden p-0"
            >
                {children}
            </HoverCardContent>
        </HoverCard>
    )
}

/**
 * A receipt, drawn like an approval card: a header (the Mark, what happened, what it touched),
 * the changes as rows, and a footer with the actions on the right.
 */
const Receipt = ({
    icon,
    title,
    meta,
    rows,
    actions,
}: {
    icon: ReactNode
    title: string
    meta?: string
    rows: readonly ResultChange[]
    actions?: ReactNode
}) => {
    return (
        <div className="flex min-w-0 flex-col">
            <div className="flex min-w-0 items-center gap-3 px-3 pb-2 pt-3">
                <IconTile size={24} aria-hidden>
                    {icon}
                </IconTile>
                <div className="flex min-w-0 flex-col">
                    <span className="truncate text-label font-medium text-foreground">{title}</span>
                    {meta ? (
                        <span className="truncate text-meta text-muted-foreground">{meta}</span>
                    ) : null}
                </div>
            </div>
            {rows.length ? (
                <ul className="m-0 flex min-w-0 list-none flex-col px-3 pb-2 pl-12">
                    {rows.map((row, index) => (
                        <li
                            key={`${row.label}-${index}`}
                            className="flex min-h-6 min-w-0 items-center gap-2 text-meta"
                        >
                            <span className="shrink-0 text-foreground">{row.label}</span>
                            {row.summary ? (
                                <span
                                    className="min-w-0 truncate text-muted-foreground"
                                    title={row.summary}
                                >
                                    {row.summary}
                                </span>
                            ) : null}
                        </li>
                    ))}
                </ul>
            ) : null}
            {actions ? (
                <div className="flex min-h-10 min-w-0 items-center gap-2 bg-muted py-1.5 pl-3 pr-1.5">
                    {actions ? (
                        <div className="ml-auto flex shrink-0 items-center gap-1">{actions}</div>
                    ) : null}
                </div>
            ) : null}
        </div>
    )
}

/**
 * A pill's place under the answer when the answer never names its result: the verb, then the pill.
 * Nothing while the answer shows the pill.
 */
const MentionFallback = ({
    id,
    text,
    verb,
    pill,
}: {
    id: string
    text: string | undefined
    verb: string
    pill: (words: ReactNode, href?: string) => ReactNode
}) => {
    const shown = useRegisterResultMention(text ? {id, text, render: pill} : null)
    if (shown) return null
    return (
        <span className="inline-flex min-w-0 items-center gap-1 text-label text-muted-foreground">
            {verb}
            {pill(text ?? verb)}
        </span>
    )
}

/** A result the host draws as a pill (a test session): the words to find, and its receipt. */
export const ResultMention = ({
    id,
    text,
    verb,
    icon,
    title,
    meta,
    rows = [],
    actions,
    onOpen,
}: {
    id: string
    /** The words the answer is searched for, and the pill's text when it is not found. */
    text: string
    /** The words before the pill when the answer does not name it. */
    verb: string
    icon: ReactNode
    title: string
    meta?: string
    rows?: readonly ResultChange[]
    actions?: ReactNode
    /** What a click on the pill opens. */
    onOpen?: () => void
}) => {
    const pill = (words: ReactNode) => (
        <ResultPill icon={icon} text={words} label={title} onOpen={onOpen}>
            <Receipt icon={icon} title={title} meta={meta} rows={rows} actions={actions} />
        </ResultPill>
    )
    return <MentionFallback id={id} text={text} verb={verb} pill={pill} />
}

export interface ChangeResultRowProps {
    state: RowState
    /** The agent the call changed, named on the line. */
    agentName?: string
    /** The call made the agent: the saved line says "Created", not "Updated". */
    created?: boolean
    /** What the call changed, for the saved line ("Instructions, Model"). */
    summary?: string
    /** The changes the saved line lists when it opens. */
    changes?: readonly ResultChange[]
    /** The saved line's title, for a call that saved no version ("Created the schedule …"). */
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
    className?: string
}

export const ChangeResultRow = ({
    state,
    agentName,
    created = false,
    summary,
    changes = [],
    savedTitle,
    readOnlyNote,
    onView,
    onRevert,
    onTryAgain,
    touch = false,
    className = "",
}: ChangeResultRowProps) => {
    const t = useT(chatChangeCardStatesCatalog)
    const touchCls = touch ? TOUCH_AREA : ""
    let icon: ReactNode
    let verb: string
    let name: string | undefined = agentName
    let lineSummary: string | undefined
    let summaryTone: "muted" | "danger" = "muted"
    let trailing: ReactNode = null
    let detail: ReactNode = null
    switch (state.kind) {
        case "waiting":
            icon = (
                <LineIcon>
                    <Spinner className="size-3" />
                </LineIcon>
            )
            verb = name ? t("chat.changeCardStates.saving") : t("chat.changeCardStates.waiting")
            lineSummary = t("chat.changeCardStates.answerSaved")
            break
        case "saved": {
            icon = (
                <LineIcon>
                    <Check size={12} />
                </LineIcon>
            )
            if (savedTitle) {
                verb = savedTitle
                name = undefined
                lineSummary = agentName
            } else {
                verb = created
                    ? t("chat.changeCardStates.created")
                    : name
                      ? t("chat.changeCardStates.updated")
                      : t("chat.changeCardStates.saved")
                lineSummary = summary
            }
            const actions =
                onView || onRevert ? (
                    <>
                        {onView ? (
                            <Button variant="ghost" size="xs" className={touchCls} onClick={onView}>
                                {t("chat.changeCardStates.view")}
                            </Button>
                        ) : null}
                        {onRevert ? (
                            <Button
                                variant="ghost"
                                size="xs"
                                className={`text-muted-foreground hover:text-foreground ${touchCls}`}
                                onClick={onRevert}
                            >
                                {t("chat.changeCardStates.revert")}
                            </Button>
                        ) : null}
                    </>
                ) : null
            detail =
                changes.length || actions ? (
                    <SavedDetail changes={changes} actions={actions} />
                ) : null
            break
        }
        case "denied":
            icon = (
                <LineIcon>
                    <X size={12} />
                </LineIcon>
            )
            verb = name ? t("chat.changeCardStates.deniedShort") : t("chat.changeCardStates.denied")
            lineSummary = t("chat.changeCardStates.nothingSaved")
            break
        case "not_saved":
            icon = (
                <LineIcon tone="danger">
                    <Warning size={12} />
                </LineIcon>
            )
            verb = t("chat.changeCardStates.notSaved")
            lineSummary = t(REASON_KEY[state.reason])
            summaryTone = "danger"
            trailing =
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
            icon = (
                <LineIcon>
                    <LockSimple size={12} />
                </LineIcon>
            )
            verb = t("chat.changeCardStates.readOnly")
            name = undefined
            lineSummary = readOnlyNote || t("chat.changeCardStates.readOnlyDetail")
            break
    }
    return (
        <div className={`flex min-w-0 flex-col ${className}`}>
            <ResultLine
                icon={icon}
                verb={verb}
                name={name}
                summary={lineSummary}
                summaryTone={summaryTone}
                trailing={trailing}
                detail={detail}
                testId={`change-result-${state.kind === "not_saved" ? state.reason : state.kind}`}
                status={state.kind === "waiting"}
            />
        </div>
    )
}

/** The call's changes, named by their section, and the agent it changed. */
const useChangeCallSummary = (call: Pick<ChangeCall, "toolName" | "input">) => {
    const t = useT(chatChangeCardStatesCatalog, chatChangeCardCatalog)
    // Not memoized: the describers translate with the active language, which can change.
    const preview = describeApproval({
        approvalId: "",
        toolName: call.toolName,
        input: call.input,
    })
    const blocks = groupChanges(preview.changes ?? [])
    // The call may name the agent by its id: the name comes from the base revision's agent.
    const agentName =
        useChangeVersions(preview.base).agentName ?? preview.header?.path[0] ?? preview.agentName
    const sections = [...new Set(blocks.map((block) => block.path[0] || block.title))]
    return {
        agentName,
        created: Boolean(preview.header),
        summary: sections.length ? sections.join(", ") : undefined,
        changes: blocks.map((block) => ({
            label: blockLabel(block),
            summary: blockSummary(block, t),
        })),
    }
}

const stringField = (value: unknown, field: string): string | undefined => {
    const found = asRecord(value)?.[field]
    return typeof found === "string" && found.trim() ? found.trim() : undefined
}

/** The done line of an agent write tool, from its result: what it made, and the agent. A name the
 * result does not carry comes from the call, as the approval card words it. */
const useAgentWriteRow = (
    call: Pick<ChangeCall, "toolName" | "input" | "output">,
): {title: string; agent?: string; name: string; verb: string; icon: typeof FileText} | null => {
    const t = useT(chatChangeCardStatesCatalog)
    if (!isAgentWriteTool(call.toolName)) return null
    const result = toolOutputRecord(call.output)
    const agent = stringField(result?.agent, "name")
    const tool = canonicalClientToolName(call.toolName)
    if (tool === "write_agent_file") {
        const path = stringField(result, "path") ?? stringField(call.input, "path") ?? ""
        return {
            title: t("chat.changeCardStates.wroteFile", {path}),
            agent,
            name: path,
            verb: t("chat.changeCardStates.wroteVerb"),
            icon: FileText,
        }
    }
    const made = tool === "create_agent_schedule" ? result?.schedule : result?.subscription
    const name =
        stringField(made, "name") ??
        stringField(call.input, "name") ??
        stringField(asRecord(call.input)?.data, "event_key") ??
        ""
    const schedule = tool === "create_agent_schedule"
    return {
        title: schedule
            ? t("chat.changeCardStates.createdSchedule", {name})
            : t("chat.changeCardStates.createdTrigger", {name}),
        agent,
        name,
        verb: schedule
            ? t("chat.changeCardStates.createdScheduleVerb")
            : t("chat.changeCardStates.createdTriggerVerb"),
        icon: schedule ? CalendarBlank : Lightning,
    }
}

/** A version of an agent, as the version history opens it. */
export interface ChangeVersionRef {
    workflowId: string
    revisionId: string
}

/** What a host does from a result line. Each one is optional: a missing one hides its button. */
export interface ChangeResultActions {
    /** Show the saved version. */
    onView?: (version: ChangeVersionRef) => void
    /** Go back to the version the call changed. */
    onRevert?: (version: ChangeVersionRef) => void
    /** Ask the builder to read the agent again. */
    onTryAgain?: () => void
    /** Show the agent a call saved (the builder's side pane). A click on its pill does this. */
    onOpenAgent?: (agent: {id: string; name: string}) => void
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
    const described = useChangeCallSummary(call)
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
            agentName={written ? written.agent : described.agentName}
            created={described.created}
            summary={described.summary}
            changes={written ? [] : described.changes}
            savedTitle={written?.title}
            touch={touch}
            onView={viewed && onView ? () => onView(viewed) : undefined}
            onRevert={base && onRevert ? () => onRevert(base) : undefined}
            onTryAgain={onTryAgain}
        />
    )
}

/** A saved change call as a pill the answer can name: the agent, and its receipt. */
const SavedCallMention = ({
    call,
    actions,
    touch,
}: {
    call: ChangeCall
    actions?: ChangeResultActions
    touch: boolean
}) => {
    const t = useT(chatChangeCardStatesCatalog)
    const described = useChangeCallSummary(call)
    const {onView, onRevert} = actions ?? {}
    const saved = call.state.kind === "saved" ? call.state : null
    const workflowId = saved?.workflowId
    const viewed =
        workflowId && saved.revisionId ? {workflowId, revisionId: saved.revisionId} : null
    const base =
        workflowId && call.baseRevisionId ? {workflowId, revisionId: call.baseRevisionId} : null
    const verb = described.created
        ? t("chat.changeCardStates.created")
        : t("chat.changeCardStates.updated")
    const touchCls = touch ? TOUCH_AREA : ""
    // The agent's own icon; agents with none fall back to the robot.
    const mark = (size: number) => (
        <AgentGlyph
            workflowId={workflowId}
            size={size}
            fallback={<Robot size={size} className="text-muted-foreground" />}
        />
    )
    // The chip wears the agent's colours; an agent with none keeps the neutral chip.
    const chip = useAgentIconChrome(workflowId, {size: 12, fallbackGlyph: null})
    const buttons =
        (viewed && onView) || (base && onRevert) ? (
            <>
                {viewed && onView ? (
                    <Button
                        variant="ghost"
                        size="xs"
                        className={touchCls}
                        onClick={() => onView(viewed)}
                    >
                        {t("chat.changeCardStates.view")}
                    </Button>
                ) : null}
                {base && onRevert ? (
                    <Button
                        variant="ghost"
                        size="xs"
                        className={`text-muted-foreground hover:text-foreground ${touchCls}`}
                        onClick={() => onRevert(base)}
                    >
                        {t("chat.changeCardStates.revert")}
                    </Button>
                ) : null}
            </>
        ) : null
    const pill = (words: ReactNode, href?: string) => (
        <ResultPill
            icon={mark(12)}
            tint={chip.customised ? {className: chip.className, style: chip.style} : undefined}
            onOpen={
                workflowId && actions?.onOpenAgent
                    ? () =>
                          actions.onOpenAgent?.({
                              id: workflowId,
                              name: described.agentName ?? "",
                          })
                    : viewed && onView
                      ? () => onView(viewed)
                      : undefined
            }
            text={words}
            label={`${verb} ${described.agentName ?? ""}`.trim()}
        >
            <Receipt
                icon={mark(14)}
                title={`${verb} ${described.agentName ?? ""}`.trim()}
                meta={described.summary}
                rows={described.changes}
                actions={
                    href || buttons ? (
                        <>
                            {href ? (
                                <Button variant="ghost" size="xs" className={touchCls} asChild>
                                    <a href={href}>{t("chat.changeCardStates.openAgent")}</a>
                                </Button>
                            ) : null}
                            {buttons}
                        </>
                    ) : null
                }
            />
        </ResultPill>
    )
    return (
        <MentionFallback id={call.toolCallId} text={described.agentName} verb={verb} pill={pill} />
    )
}

/** A file, schedule or trigger the builder made, as a pill on its name. */
const WrittenCallMention = ({call}: {call: ChangeCall}) => {
    const written = useAgentWriteRow(call)
    if (!written) return null
    const Icon = written.icon
    const pill = (words: ReactNode) => (
        <ResultPill icon={<Icon size={12} aria-hidden />} text={words} label={written.title}>
            <Receipt
                icon={<Icon size={14} />}
                title={written.title}
                meta={written.agent}
                rows={[]}
            />
        </ResultPill>
    )
    return (
        <MentionFallback
            id={call.toolCallId}
            text={written.name || undefined}
            verb={written.verb}
            pill={pill}
        />
    )
}

/**
 * The result lines of one message's change calls, in message order: each call keeps its own line,
 * also when several calls were answered with one "Approve all". A call that still waits for an
 * answer has no line (the approval dock shows its card).
 */
export const ChangeResultRows = ({
    parts,
    actions,
    finished = false,
    touch = false,
    pills = false,
    className = "",
}: {
    parts: readonly unknown[] | undefined
    actions?: ChangeResultActions
    /** The turn is over: a call with no result by now has no line. */
    finished?: boolean
    touch?: boolean
    /**
     * R2: a saved change is a pill the answer names (inside a
     * `ResultMentionsProvider`); one the answer does not name shows on a line here. Every other
     * state keeps its line, so nothing that went wrong hides in a pill.
     */
    pills?: boolean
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
    if (pills) {
        const asPill = (call: ChangeCall) => call.state.kind === "saved"
        // A denial is the person's own act, and the activity already says "You denied …".
        const lines = calls.filter((call) => !asPill(call) && call.state.kind !== "denied")
        return (
            <>
                {lines.length ? (
                    <div
                        className={`flex min-w-0 flex-col gap-0.5 ${className}`}
                        data-testid="change-results"
                    >
                        {lines.map((call) => (
                            <CallRow
                                key={call.toolCallId || calls.indexOf(call)}
                                call={call}
                                actions={
                                    recovered(calls.indexOf(call))
                                        ? {...actions, onTryAgain: undefined}
                                        : actions
                                }
                                touch={touch}
                            />
                        ))}
                    </div>
                ) : null}
                {/* The pills the answer does not name; empty (and hidden) when it names them all. */}
                <div
                    className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 empty:hidden"
                    data-testid="change-result-pills"
                >
                    {calls
                        .filter(asPill)
                        .map((call) =>
                            isAgentWriteTool(call.toolName) ? (
                                <WrittenCallMention key={call.toolCallId} call={call} />
                            ) : (
                                <SavedCallMention
                                    key={call.toolCallId}
                                    call={call}
                                    actions={actions}
                                    touch={touch}
                                />
                            ),
                        )}
                </div>
            </>
        )
    }
    return (
        <div className={`flex min-w-0 flex-col gap-0.5 ${className}`} data-testid="change-results">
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
