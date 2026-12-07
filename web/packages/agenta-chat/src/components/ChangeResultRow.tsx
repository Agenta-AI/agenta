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
import {
    useEffect,
    useId,
    useMemo,
    useRef,
    useState,
    type CSSProperties,
    type MouseEvent,
    type PointerEvent,
    type ReactNode,
} from "react"

import {AgentGlyph, useAgentIconChrome} from "@agenta/entity-ui/agent"
import {useT} from "@agenta/i18n"
import chatChangeCardCatalog from "@agenta/i18n/catalogs/chat.changeCard"
import chatChangeCardStatesCatalog from "@agenta/i18n/catalogs/chat.changeCardStates"
import {canonicalClientToolName} from "@agenta/shared/clientTools"
import {asRecord} from "@agenta/shared/utils"
import {IconTile} from "@agenta/ui/composed"
import {HeightCollapse} from "@agenta/ui/layout"
import {
    Button,
    buttonVariants,
    CollapseCaret,
    Popover,
    PopoverContent,
    PopoverTrigger,
    Spinner,
} from "@agenta/ui/ui"
import {
    CalendarBlank,
    CheckCircle,
    FileText,
    Lightning,
    LockSimple,
    Robot,
    WarningCircle,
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

import {
    AgentMark,
    CARD_ACTIONS,
    CARD_FOOTER,
    ChangeRow,
    ChangeRowGuide,
    CHANGE_ROW,
    NAME_SLOT,
    RowMark,
    withName,
} from "./changeParts"
import {ApprovalHeader, blockLabel, blockSummary, groupChanges} from "./ChangeSections"
import {ChatAnchor} from "./ChatAnchor"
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

/** One change of a saved line's detail: its label and a few words on what it does. */
export interface ResultChange {
    label: string
    summary?: string
}

/** One result line: the Mark, the title, a summary, then an action or the detail's caret. */
const ResultLine = ({
    icon,
    title,
    named = false,
    summary,
    summaryTone = "muted",
    trailing,
    detail,
    testId,
    status = false,
    className = "",
}: {
    icon: ReactNode
    /** The whole title; a name inside it is drawn in the foreground color. */
    title: ReactNode
    /** The title carries a name: its other words are muted. */
    named?: boolean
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
                    className={`min-w-0 truncate text-label ${
                        named ? "text-muted-foreground" : "text-foreground"
                    }`}
                >
                    {title}
                </span>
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
                        className={`${CHANGE_ROW} -mx-2 flex-1 cursor-pointer rounded-md border-0 bg-transparent px-2 text-left focus-ring hover:bg-accent`}
                    >
                        {text}
                        <CollapseCaret open={open} />
                    </button>
                ) : (
                    <div className={`${CHANGE_ROW} flex-1`}>{text}</div>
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

/** The opened part of a line: its changes, then its actions, under the line's text. */
const SavedDetail = ({
    changes,
    actions,
}: {
    changes: readonly ResultChange[]
    actions: ReactNode
}) => (
    <ChangeRowGuide className="flex items-start gap-2 pb-1">
        {changes.length ? (
            <ul className="m-0 flex min-w-0 flex-1 list-none flex-col p-0">
                {changes.map((change, index) => (
                    <ChangeRow
                        as="li"
                        key={`${change.label}-${index}`}
                        label={change.label}
                        summary={change.summary}
                    />
                ))}
            </ul>
        ) : null}
        {actions ? <div className="ml-auto flex shrink-0 items-center gap-1">{actions}</div> : null}
    </ChangeRowGuide>
)

/** A result named in the answer (R2): hover previews the receipt; tap or Enter opens it. */
const PILL =
    "relative mx-0.5 inline-flex max-w-full cursor-pointer items-center gap-1 rounded-sm border-0 px-1.5 py-0.5 align-middle text-label focus-ring after:pointer-events-none after:absolute after:inset-0 after:rounded-sm after:content-[''] hover:after:bg-accent aria-expanded:after:bg-accent"

const HOVER_OPEN_MS = 250
const HOVER_CLOSE_MS = 150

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
    /** The agent's own colours: the chip takes its fill in place of the neutral one. */
    tint?: {className: string; style?: CSSProperties}
    /** The primary action a mouse click runs (open the agent, the session). */
    onOpen?: () => void
    children: ReactNode
}) => {
    const [open, setOpen] = useState(false)
    // The pointer of the last press: a click with no mouse press behind it is a tap or a key.
    const pointer = useRef("")
    // Opened by a mouse hover: it takes no focus, and closes when the pointer leaves.
    const byHover = useRef(false)
    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
    const contentRef = useRef<HTMLDivElement>(null)
    useEffect(() => () => clearTimeout(timer.current), [])
    const later = (next: boolean, ms: number) => {
        clearTimeout(timer.current)
        timer.current = setTimeout(() => {
            if (next) byHover.current = true
            setOpen(next)
        }, ms)
    }
    const hoverIn = (event: PointerEvent) => {
        if (event.pointerType !== "mouse") return
        if (open) clearTimeout(timer.current)
        else later(true, HOVER_OPEN_MS)
    }
    const hoverOut = (event: PointerEvent) => {
        if (event.pointerType !== "mouse") return
        if (!open) return clearTimeout(timer.current)
        // Focus inside the receipt keeps it open.
        if (!byHover.current || contentRef.current?.contains(document.activeElement)) return
        later(false, HOVER_CLOSE_MS)
    }
    const onClick = (event: MouseEvent) => {
        const mouse = event.detail > 0 && pointer.current === "mouse"
        pointer.current = ""
        clearTimeout(timer.current)
        if (!mouse) {
            // A tap or a key: the trigger toggles the receipt and focus moves into it.
            byHover.current = false
            return
        }
        event.preventDefault()
        if (onOpen) {
            setOpen(false)
            onOpen()
            return
        }
        byHover.current = true
        setOpen(true)
    }
    return (
        <Popover
            open={open}
            onOpenChange={(next) => {
                clearTimeout(timer.current)
                setOpen(next)
            }}
        >
            <PopoverTrigger asChild>
                <button
                    type="button"
                    data-testid="change-result-pill"
                    className={`${PILL} ${tint ? tint.className : "bg-secondary"}`}
                    style={tint?.style}
                    onPointerDown={(event) => {
                        pointer.current = event.pointerType
                    }}
                    onPointerEnter={hoverIn}
                    onPointerLeave={hoverOut}
                    onClick={onClick}
                >
                    <span className="flex shrink-0 text-muted-foreground">{icon}</span>
                    <span className="min-w-0 truncate text-foreground">{text}</span>
                </button>
            </PopoverTrigger>
            <PopoverContent
                ref={contentRef}
                aria-label={label}
                align="start"
                className="w-popover-md max-w-(--radix-popover-content-available-width) overflow-hidden p-0"
                onPointerEnter={hoverIn}
                onPointerLeave={hoverOut}
                onOpenAutoFocus={(event) => {
                    if (byHover.current) event.preventDefault()
                }}
                onCloseAutoFocus={(event) => {
                    if (byHover.current) event.preventDefault()
                }}
            >
                {children}
            </PopoverContent>
        </Popover>
    )
}

/** A receipt, drawn like an approval card: header, change rows, card footer. */
const Receipt = ({
    mark,
    title,
    meta,
    rows,
    actions,
}: {
    /** A 24 px Mark. */
    mark: ReactNode
    title: string
    meta?: string
    rows: readonly ResultChange[]
    actions?: ReactNode
}) => (
    <div className={`flex min-w-0 flex-col ${actions ? "" : "pb-1"}`}>
        <ApprovalHeader mark={mark} title={title} meta={meta} />
        {rows.length ? (
            <ul className="m-0 flex min-w-0 list-none flex-col p-0 pl-12 pr-3">
                {rows.map((row, index) => (
                    <ChangeRow
                        as="li"
                        key={`${row.label}-${index}`}
                        label={row.label}
                        summary={row.summary}
                    />
                ))}
            </ul>
        ) : null}
        {actions ? (
            <div className={CARD_FOOTER}>
                <div className={CARD_ACTIONS}>{actions}</div>
            </div>
        ) : null}
    </div>
)

/** The pill in a sentence under the answer, once the answer has had a frame to claim it. */
const MentionFallback = ({
    id,
    text,
    sentence,
    lead,
    words,
    pill,
}: {
    id: string
    /** The name the answer is searched for. */
    text: string | undefined
    /** The translated sentence for a name (`t("…", {name})`). */
    sentence?: (name: string) => string
    /** Words before the pill, for a host that gives no sentence. */
    lead?: string
    /** The pill's words when there is no name. */
    words: string
    pill: (words: ReactNode, href?: string) => ReactNode
}) => {
    const {shown, ready} = useRegisterResultMention(text ? {id, text, render: pill} : null)
    if (shown || !ready) return null
    return (
        <span className="min-w-0 text-label text-muted-foreground">
            {text && sentence ? (
                withName(sentence(NAME_SLOT), pill(text))
            ) : (
                <>
                    {lead ? `${lead} ` : null}
                    {pill(text ?? words)}
                </>
            )}
        </span>
    )
}

/** A result the host draws as a pill (a test session): the words to find, and its receipt. */
export const ResultMention = ({
    id,
    text,
    sentence,
    icon,
    title,
    meta,
    rows = [],
    actions,
    onOpen,
    openLabel,
}: {
    id: string
    /** The words the answer is searched for, and the pill's text when it is not found. */
    text: string
    /** The sentence under the answer when it does not name the result: `(name) => t("…", {name})`. */
    sentence: (name: string) => string
    /** The result's 12 px icon. */
    icon: ReactNode
    title: string
    meta?: string
    rows?: readonly ResultChange[]
    actions?: ReactNode
    /** The primary action: a mouse click on the pill runs it. */
    onOpen?: () => void
    /** The primary action's label: the receipt then shows it as a button. */
    openLabel?: string
}) => {
    const primary =
        onOpen && openLabel ? (
            <Button size="compact" onClick={onOpen}>
                {openLabel}
            </Button>
        ) : null
    const pill = (words: ReactNode) => (
        <ResultPill icon={icon} text={words} label={title} onOpen={onOpen}>
            <Receipt
                mark={
                    <IconTile size={24} aria-hidden>
                        {icon}
                    </IconTile>
                }
                title={title}
                meta={meta}
                rows={rows}
                actions={
                    actions || primary ? (
                        <>
                            {actions}
                            {primary}
                        </>
                    ) : null
                }
            />
        </ResultPill>
    )
    return <MentionFallback id={id} text={text} sentence={sentence} words={title} pill={pill} />
}

type NamedKey =
    | "chat.changeCardStates.savingName"
    | "chat.changeCardStates.createdName"
    | "chat.changeCardStates.updatedName"
    | "chat.changeCardStates.deniedName"
    | "chat.changeCardStates.notSavedName"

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
    className = "",
}: ChangeResultRowProps) => {
    const t = useT(chatChangeCardStatesCatalog)
    const name = agentName
    // One sentence with the agent's name in the foreground color.
    const named = (key: NamedKey) =>
        withName(t(key, {name: NAME_SLOT}), <span className="text-foreground">{name}</span>)
    let icon: ReactNode
    let title: ReactNode
    let lineSummary: string | undefined
    let summaryTone: "muted" | "danger" = "muted"
    let trailing: ReactNode = null
    let detail: ReactNode = null
    let hasName = Boolean(name)
    switch (state.kind) {
        case "waiting":
            icon = (
                <RowMark>
                    <Spinner />
                </RowMark>
            )
            title = name
                ? named("chat.changeCardStates.savingName")
                : t("chat.changeCardStates.waiting")
            lineSummary = t("chat.changeCardStates.answerSaved")
            break
        case "saved": {
            icon = (
                <RowMark>
                    <CheckCircle />
                </RowMark>
            )
            if (savedTitle) {
                title = savedTitle
                hasName = false
                lineSummary = agentName
            } else {
                title = !name
                    ? t("chat.changeCardStates.saved")
                    : created
                      ? named("chat.changeCardStates.createdName")
                      : named("chat.changeCardStates.updatedName")
                lineSummary = summary
            }
            const actions =
                onView || onRevert ? (
                    <>
                        {onView ? (
                            <Button variant="ghost" size="compact" onClick={onView}>
                                {t("chat.changeCardStates.view")}
                            </Button>
                        ) : null}
                        {onRevert ? (
                            <Button variant="ghost" size="compact" onClick={onRevert}>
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
                <RowMark>
                    <X />
                </RowMark>
            )
            title = name
                ? named("chat.changeCardStates.deniedName")
                : t("chat.changeCardStates.denied")
            lineSummary = t("chat.changeCardStates.nothingSaved")
            break
        case "not_saved":
            icon = (
                <RowMark tone="danger">
                    <WarningCircle />
                </RowMark>
            )
            title = name
                ? named("chat.changeCardStates.notSavedName")
                : t("chat.changeCardStates.notSaved")
            lineSummary = t(REASON_KEY[state.reason])
            summaryTone = "danger"
            trailing =
                state.reason === "conflict" && onTryAgain ? (
                    <Button variant="outline" size="compact" onClick={onTryAgain}>
                        {t("chat.changeCardStates.tryAgain")}
                    </Button>
                ) : null
            break
        case "read_only":
            icon = (
                <RowMark>
                    <LockSimple />
                </RowMark>
            )
            title = t("chat.changeCardStates.readOnly")
            hasName = false
            lineSummary = readOnlyNote || t("chat.changeCardStates.readOnlyDetail")
            break
    }
    return (
        <div className={`flex min-w-0 flex-col ${className}`}>
            <ResultLine
                icon={icon}
                title={title}
                named={hasName}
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
): {
    title: string
    agent?: string
    name: string
    sentence: (name: string) => string
    icon: typeof FileText
} | null => {
    const t = useT(chatChangeCardStatesCatalog)
    if (!isAgentWriteTool(call.toolName)) return null
    const result = toolOutputRecord(call.output)
    const agent = stringField(result?.agent, "name")
    const tool = canonicalClientToolName(call.toolName)
    if (tool === "write_agent_file") {
        const path = stringField(result, "path") ?? stringField(call.input, "path") ?? ""
        const sentence = (value: string) => t("chat.changeCardStates.wroteFile", {path: value})
        return {title: sentence(path), agent, name: path, sentence, icon: FileText}
    }
    const made = tool === "create_agent_schedule" ? result?.schedule : result?.subscription
    const name =
        stringField(made, "name") ??
        stringField(call.input, "name") ??
        stringField(asRecord(call.input)?.data, "event_key") ??
        ""
    const schedule = tool === "create_agent_schedule"
    const sentence = (value: string) =>
        schedule
            ? t("chat.changeCardStates.createdSchedule", {name: value})
            : t("chat.changeCardStates.createdTrigger", {name: value})
    return {
        title: sentence(name),
        agent,
        name,
        sentence,
        icon: schedule ? CalendarBlank : Lightning,
    }
}

/** A version of an agent, as the version history opens it. */
export interface ChangeVersionRef {
    workflowId: string
    revisionId: string
    /** The agent's name, when the call names it. */
    name?: string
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

const CallRow = ({call, actions}: {call: ChangeCall; actions?: ChangeResultActions}) => {
    const described = useChangeCallSummary(call)
    const written = useAgentWriteRow(call)
    const {onView, onRevert, onTryAgain} = actions ?? {}
    const saved = call.state.kind === "saved" ? call.state : null
    const workflowId = saved?.workflowId
    const agentName = written ? written.agent : described.agentName
    const viewed =
        workflowId && saved.revisionId
            ? {workflowId, revisionId: saved.revisionId, name: agentName}
            : null
    const base =
        workflowId && call.baseRevisionId
            ? {workflowId, revisionId: call.baseRevisionId, name: agentName}
            : null
    return (
        <ChangeResultRow
            state={call.state as RowState}
            agentName={agentName}
            created={described.created}
            summary={described.summary}
            changes={written ? [] : described.changes}
            savedTitle={written?.title}
            onView={viewed && onView ? () => onView(viewed) : undefined}
            onRevert={base && onRevert ? () => onRevert(base) : undefined}
            onTryAgain={onTryAgain}
        />
    )
}

/** A saved change call as a pill the answer can name: the agent, and its receipt. */
const SavedCallMention = ({call, actions}: {call: ChangeCall; actions?: ChangeResultActions}) => {
    const t = useT(chatChangeCardStatesCatalog)
    const described = useChangeCallSummary(call)
    const {onView, onRevert, onOpenAgent} = actions ?? {}
    const saved = call.state.kind === "saved" ? call.state : null
    const workflowId = saved?.workflowId
    const viewed =
        workflowId && saved.revisionId
            ? {workflowId, revisionId: saved.revisionId, name: described.agentName}
            : null
    const base =
        workflowId && call.baseRevisionId
            ? {workflowId, revisionId: call.baseRevisionId, name: described.agentName}
            : null
    const name = described.agentName
    const sentence = (value: string) =>
        described.created
            ? t("chat.changeCardStates.createdName", {name: value})
            : t("chat.changeCardStates.updatedName", {name: value})
    const title = name ? sentence(name) : t("chat.changeCardStates.saved")
    // The chip wears the agent's colours; an agent with none keeps the neutral chip.
    const chip = useAgentIconChrome(workflowId, {size: 12, fallbackGlyph: null})
    const openAgent =
        workflowId && onOpenAgent
            ? () => onOpenAgent({id: workflowId, name: name ?? ""})
            : undefined
    const view = viewed && onView ? () => onView(viewed) : undefined
    const pill = (words: ReactNode, href?: string) => {
        // The primary action, always a button: touch and keyboard cannot click the pill for it.
        const primary = openAgent ? (
            <Button size="compact" onClick={openAgent}>
                {t("chat.changeCardStates.openAgent")}
            </Button>
        ) : href ? (
            <ChatAnchor href={href} className={buttonVariants({size: "compact"})}>
                {t("chat.changeCardStates.openAgent")}
            </ChatAnchor>
        ) : null
        const buttons =
            view || (base && onRevert) || primary ? (
                <>
                    {view ? (
                        <Button variant="ghost" size="compact" onClick={view}>
                            {t("chat.changeCardStates.view")}
                        </Button>
                    ) : null}
                    {base && onRevert ? (
                        <Button variant="ghost" size="compact" onClick={() => onRevert(base)}>
                            {t("chat.changeCardStates.revert")}
                        </Button>
                    ) : null}
                    {primary}
                </>
            ) : null
        return (
            <ResultPill
                icon={
                    <AgentGlyph workflowId={workflowId} size={12} fallback={<Robot size={12} />} />
                }
                tint={chip.customised ? {className: chip.className, style: chip.style} : undefined}
                onOpen={openAgent ?? view}
                text={words}
                label={title}
            >
                <Receipt
                    mark={<AgentMark workflowId={workflowId} />}
                    title={title}
                    meta={described.summary}
                    rows={described.changes}
                    actions={buttons}
                />
            </ResultPill>
        )
    }
    return (
        <MentionFallback
            id={call.toolCallId}
            text={name}
            sentence={sentence}
            words={title}
            pill={pill}
        />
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
                mark={
                    <IconTile size={24} aria-hidden>
                        <Icon />
                    </IconTile>
                }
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
            sentence={written.sentence}
            words={written.title}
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
    pills = false,
    className = "",
}: {
    parts: readonly unknown[] | undefined
    actions?: ChangeResultActions
    /** The turn is over: a call with no result by now has no line. */
    finished?: boolean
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
        // A denial keeps its quiet line: the activity that also says it starts folded.
        const lines = calls.filter((call) => !asPill(call))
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
                />
            ))}
        </div>
    )
}
