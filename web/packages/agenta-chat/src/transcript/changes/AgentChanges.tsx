import {useMemo, type ReactNode} from "react"

import {AgentGlyph, useAgentIconChrome} from "@agenta/entity-ui/agent"
import {formatList, useT} from "@agenta/i18n"
import chatChangeCardStatesCatalog from "@agenta/i18n/catalogs/chat.changeCardStates"
import chatTranscriptCatalog from "@agenta/i18n/catalogs/chat.transcript"
import {canonicalClientToolName} from "@agenta/shared/clientTools"
import {asRecord} from "@agenta/shared/utils"
import {CardRow, IconTile} from "@agenta/ui/composed"
import {Button} from "@agenta/ui/ui"
import {CalendarBlank, FileText, Lightning, Robot, type Icon} from "@phosphor-icons/react"

import {AgentMark} from "../../components/changeParts"
import {groupChanges} from "../../components/ChangeSections"
import {ChatAnchor} from "../../components/ChatAnchor"
import {useChangeVersions} from "../../hooks/useChangeVersions"
import {answeredChangeCalls, isAgentWriteTool, toolOutputRecord, type ChangeCall} from "../../model"
import {agentCallTarget} from "../../model/approvalDescribers/describeAgentChanges"
import {describeApproval} from "../../model/approvalPreview"

import {AgentChangeCard} from "./AgentChangeCard"
import {ResultMention} from "./ResultMention"
import {ResultPill} from "./ResultPill"

/** A version of an agent, as the version history opens it. */
export interface ChangeVersionRef {
    workflowId: string
    revisionId: string
    /** The agent's name, when the call names it. */
    name?: string
}

/** What a host does from a change. Each one is optional: a missing one hides its button. */
export interface AgentChangeActions {
    /** Shows the saved version, where it can also be undone. */
    onView?: (version: ChangeVersionRef) => void
    /** Asks the agent to read the configuration again and repeat the change. */
    onTryAgain?: () => void
    /** Shows the agent a call saved (the builder's side pane). */
    onOpenAgent?: (agent: {id: string; name: string}) => void
}

/** What a call changes: its agent and the sections it touches. */
const useChangeSummary = ({toolName, input}: Pick<ChangeCall, "toolName" | "input">) => {
    // Not memoized: the describers translate with the active language, which can change.
    const preview = describeApproval({approvalId: "", toolName, input})
    const versions = useChangeVersions(preview.base)
    const blocks = groupChanges(preview.changes ?? [])
    const sections = [...new Set(blocks.map((block) => block.path[0] || block.title))]
    return {
        // The call may name the agent by its id: the name comes from the base revision's agent.
        agentName: versions.agentName ?? preview.header?.path[0] ?? preview.agentName,
        workflowId: versions.workflowId,
        naming: versions.naming,
        created: Boolean(preview.header),
        sections: sections.length
            ? formatList(sections, {type: "conjunction", style: "long"})
            : undefined,
    }
}

const stringField = (value: unknown, field: string): string | undefined => {
    const found = asRecord(value)?.[field]
    return typeof found === "string" && found.trim() ? found.trim() : undefined
}

const OpenCall = ({call, onTryAgain}: {call: ChangeCall; onTryAgain?: () => void}) => {
    const {agentName, workflowId, sections} = useChangeSummary(call)
    const {state} = call
    if (state.kind === "pending" || state.kind === "saved" || state.kind === "denied") return null
    return (
        <AgentChangeCard
            state={state}
            agentName={agentName}
            workflowId={workflowId}
            sections={sections}
            onTryAgain={onTryAgain}
        />
    )
}

/** A saved version of an agent: its name in the answer, or a card that offers to review it. */
const SavedCall = ({call, actions}: {call: ChangeCall; actions: AgentChangeActions}) => {
    const t = useT(chatTranscriptCatalog)
    const {agentName, created, sections, naming} = useChangeSummary(call)
    const {onView, onOpenAgent} = actions
    const saved = call.state.kind === "saved" ? call.state : null
    const workflowId = saved?.workflowId
    const chrome = useAgentIconChrome(workflowId, {size: 12, fallbackGlyph: null})

    const title = agentName ?? t("chat.transcript.changeSavedPlain")
    const detail = created
        ? t("chat.transcript.changeCreated")
        : sections
          ? t("chat.transcript.changeSaved", {sections})
          : agentName
            ? t("chat.transcript.changeSavedPlain")
            : undefined
    const openAgent =
        workflowId && onOpenAgent && (created || !saved?.revisionId)
            ? () => onOpenAgent({id: workflowId, name: agentName ?? ""})
            : undefined
    const review =
        workflowId && saved?.revisionId && onView
            ? {workflowId, revisionId: saved.revisionId, name: agentName}
            : null
    const open = openAgent ?? (review && onView ? () => onView(review) : undefined)
    const mark = <AgentMark workflowId={workflowId} size={32} />
    const action = open ? (
        <Button variant="ghost" size="sm" onClick={open}>
            {t("chat.transcript.changeReview")}
        </Button>
    ) : null

    // The name decides between the chip and the card: a card drawn before it would jump away.
    if (naming) return null
    return (
        <ResultMention
            id={call.toolCallId}
            name={agentName}
            mark={mark}
            title={title}
            detail={detail}
            end={action}
            chip={(words, href, authoredHref) => (
                <ResultPill
                    icon={
                        <AgentGlyph
                            workflowId={workflowId}
                            size={12}
                            fallback={<Robot size={12} />}
                        />
                    }
                    // The agent's tint at 60 % in light; the dark tint is already translucent.
                    tint={
                        chrome.customised
                            ? {
                                  className:
                                      "bg-[var(--agent-icon-bg)]/60 dark:bg-[var(--agent-icon-bg-dark)]",
                                  style: chrome.style,
                              }
                            : undefined
                    }
                    onOpen={open}
                    text={words}
                    label={title}
                >
                    <Receipt
                        mark={mark}
                        title={title}
                        detail={detail}
                        end={
                            action ??
                            (href ? (
                                <Button variant="ghost" size="sm" asChild>
                                    <ChatAnchor href={href} authoredHref={authoredHref}>
                                        {t("chat.transcript.changeReview")}
                                    </ChatAnchor>
                                </Button>
                            ) : null)
                        }
                    />
                </ResultPill>
            )}
        />
    )
}

/** The chip's card: the one row, without a border of its own. */
const Receipt = (row: {mark: ReactNode; title: string; detail?: string; end?: ReactNode}) => (
    <CardRow {...row} className="border-0 bg-transparent" />
)

interface WrittenThing {
    icon: Icon
    name: string
    title: string
    agent?: string
}

/** What an agent write tool made, from its result; a name it lacks comes from the call. */
const useWrittenThing = (call: ChangeCall): WrittenThing => {
    const t = useT(chatChangeCardStatesCatalog)
    const result = toolOutputRecord(call.output)
    const agent = stringField(result?.agent, "name")
    const tool = canonicalClientToolName(call.toolName)
    if (tool === "write_agent_file") {
        const path = stringField(result, "path") ?? stringField(call.input, "path") ?? ""
        return {
            icon: FileText,
            name: path.split("/").at(-1) ?? path,
            title: t("chat.changeCardStates.wroteFile", {path}),
            agent,
        }
    }
    const schedule = tool === "create_agent_schedule"
    const name =
        stringField(schedule ? result?.schedule : result?.subscription, "name") ??
        stringField(call.input, "name") ??
        stringField(asRecord(call.input)?.data, "event_key") ??
        ""
    return {
        icon: schedule ? CalendarBlank : Lightning,
        name,
        title: schedule
            ? t("chat.changeCardStates.createdSchedule", {name})
            : t("chat.changeCardStates.createdTrigger", {name}),
        agent,
    }
}

/** A file, a schedule or a trigger the builder made for an agent. */
const WrittenCall = ({call}: {call: ChangeCall}) => {
    const t = useT(chatTranscriptCatalog)
    const {icon: Glyph, name, title, agent} = useWrittenThing(call)
    const detail = agent ? t("chat.transcript.addedTo", {agent}) : undefined
    const mark = (
        <IconTile size={32}>
            <Glyph />
        </IconTile>
    )
    return (
        <ResultMention
            id={call.toolCallId}
            name={name || undefined}
            mark={mark}
            title={title}
            detail={detail}
            chip={(words) => (
                <ResultPill icon={<Glyph size={12} aria-hidden />} text={words} label={title}>
                    <Receipt mark={mark} title={name || title} detail={detail} />
                </ResultPill>
            )}
        />
    )
}

/**
 * What a turn's calls changed on agents, in call order. A saved change is a chip where the answer
 * names it (inside a `ResultMentionsProvider`), else a card; every other state keeps its card.
 */
export const AgentChanges = ({
    parts,
    actions,
    finished,
}: {
    parts: readonly unknown[]
    actions: AgentChangeActions
    /** The turn is over: a call with no result by now has no card. */
    finished: boolean
}) => {
    const calls = useMemo(() => answeredChangeCalls(parts, {finished}), [parts, finished])
    // A later call saved the same change, so this one is not news. A call that names no agent was
    // malformed: the next save of the same tool is its repeat.
    const repeated = (at: number) => {
        const {input, toolName} = calls[at]
        const target = agentCallTarget(input)
        return calls
            .slice(at + 1)
            .some(
                (later) =>
                    later.state.kind === "saved" &&
                    (agentCallTarget(later.input) === target ||
                        (target === undefined && later.toolName === toolName)),
            )
    }
    return calls.map((call, at) => {
        const key = call.toolCallId || at
        if (call.state.kind !== "saved")
            return repeated(at) ? null : (
                <OpenCall key={key} call={call} onTryAgain={actions.onTryAgain} />
            )
        return isAgentWriteTool(call.toolName) ? (
            <WrittenCall key={key} call={call} />
        ) : (
            <SavedCall key={key} call={call} actions={actions} />
        )
    })
}
