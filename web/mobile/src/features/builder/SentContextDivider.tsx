import {createElement, type ReactNode} from "react"

import {getMessageChildUpdate} from "@agenta/chat/assets"
import {AgentMark} from "@agenta/chat/dock"
import {parseTraceTime} from "@agenta/chat/model"
import {messageCreatedAtAtomFamily} from "@agenta/chat/state"
import {workflowMolecule} from "@agenta/entities/workflow"
import {richText, useT} from "@agenta/i18n"
import builderContextCatalog from "@agenta/i18n/catalogs/builder.context"
import agentPickerCatalog from "@agenta/i18n/catalogs/entityUi.agentPicker"
import {IconTile} from "@agenta/ui/composed"
import type {UIMessage} from "ai"
import {useAtomValue} from "jotai"

import {useContextText} from "./chipText"
import {ContextDivider} from "./ContextDivider"
import {
    sentContextOf,
    subjectKey,
    subjectOf,
    type BuilderSubject,
    type PagePart,
} from "./pageContext"
import {sentAtLabel} from "./sentAtLabel"
import {subjectIcon} from "./subjectIcon"

interface SentContext {
    subject: BuilderSubject
    /** Null when the message named only its subject (the builder page's agent chip). */
    page: PagePart | null
}

/** The context a message was sent with; null when it was sent with the chip removed. */
const sentContextOfMessage = (message: UIMessage): SentContext | null => {
    const context = sentContextOf(message)
    const subject = context ? subjectOf(context) : null
    return subject ? {subject, page: context?.page ?? null} : null
}

/** A message the person sent: it opens or continues a group. */
const isSent = (message: UIMessage) =>
    message.role === "user" &&
    !getMessageChildUpdate(message) &&
    message.parts.some((part) => part.type === "text" && part.text)

/**
 * A group is one subject, by id, and on a list page the item picked in it: two automations asked
 * about from the Automations page are two groups. A session part only names it (several
 * sessions, one agent).
 */
const groupKey = (context: SentContext | null) => {
    if (!context) return null
    const page = context.page
    const picked = page?.kind === "pick" ? `|${page.item.kind}:${page.item.id}` : ""
    return `${subjectKey(context.subject)}${picked}`
}

/**
 * When the person sent the message: the stored time, else the start of the turn it opened, else
 * when this browser first saw it (a message just sent). The last alone moves on each reload.
 */
const useSentAt = (message: UIMessage, startedAt: string | null): number | undefined => {
    const seen = useAtomValue(messageCreatedAtAtomFamily(message.id))
    const turnStart = parseTraceTime(startedAt)
    const stored = (message.metadata as {createdAt?: unknown} | undefined)?.createdAt
    return typeof stored === "number" ? stored : (turnStart ?? seen)
}

/**
 * The divider over a group: the mark, "About" and the name (an agent by its name alone, any other
 * subject as the chip showed it), then when the group started. A group sent with no subject is
 * "No agent", with no mark.
 */
export const SentContextDivider = ({
    context,
    message,
    startedAt,
}: {
    context: SentContext | null
    message: UIMessage
    /** When the turn the message opened started (a span time). */
    startedAt: string | null
}) => {
    const text = useContextText()
    const t = useT(builderContextCatalog, agentPickerCatalog)
    const sentAt = useSentAt(message, startedAt)
    const agentId = context?.subject.kind === "agent" ? context.subject.id : ""
    // A message sent before the agent had a name: its workflow names it now.
    const agentName = useAtomValue(workflowMolecule.selectors.artifactName(agentId))
    const agentSlug = useAtomValue(workflowMolecule.selectors.artifactSlug(agentId))
    const at = sentAt ? sentAtLabel(sentAt) : undefined
    if (!context) {
        const none = t("builder.context.noAgent")
        return <ContextDivider label={none} at={at} fullLabel={at ? `${none} · ${at}` : none} />
    }
    const name =
        context.subject.kind === "agent"
            ? context.subject.name ||
              agentName ||
              agentSlug ||
              t("entityUi.agentPicker.untitledAgent")
            : text(context.subject, context.page)
    // The mark of the picked item when there is one, else of the subject.
    const kind = context.page?.kind === "pick" ? context.page.item.kind : context.subject.kind
    const mark =
        kind === "agent" ? (
            <AgentMark workflowId={agentId} size={16} />
        ) : (
            <IconTile size={16} aria-hidden>
                {createElement(subjectIcon(kind))}
            </IconTile>
        )
    const about = t("builder.context.about", {name})
    return (
        <ContextDivider
            mark={mark}
            label={richText(about, {
                name: (words) => <b className="font-medium text-foreground">{words}</b>,
            })}
            at={at}
            fullLabel={`${t("builder.context.title")}: ${name}${at ? ` · ${at}` : ""}`}
        />
    )
}

/**
 * The `userMessageAccessory` of a builder chat: a divider where the subject changes from the
 * last earlier sent message, including to none (the chip removed), so the sticky divider never
 * names a subject the messages under it were not sent with. The first message gets one when it
 * has a subject. `earlier` is the whole history, so a group that starts above the rendered
 * turns draws no second divider.
 */
export const sentContextDivider = (
    message: UIMessage,
    earlier: UIMessage[],
    startedAt: string | null,
): ReactNode => {
    if (!isSent(message)) return null
    const context = sentContextOfMessage(message)
    const before = earlier.findLast(isSent)
    if (!before)
        return context ? (
            <SentContextDivider context={context} message={message} startedAt={startedAt} />
        ) : null
    return groupKey(sentContextOfMessage(before)) === groupKey(context) ? null : (
        <SentContextDivider context={context} message={message} startedAt={startedAt} />
    )
}
