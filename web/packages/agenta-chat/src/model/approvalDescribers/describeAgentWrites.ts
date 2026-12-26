/**
 * Plain-language copy for the builder tools that write to ANOTHER agent without saving a version
 * of it: `create_agent_schedule`, `create_agent_subscription` and `write_agent_file`. Each call
 * names its agent by the slug or id the model passed, so the card asks the host to look the agent
 * up (`agentRef`, as `start_session` does) and describes the call again with the agent's name.
 */
import {describeSchedule} from "@agenta/entities/gatewayTrigger"
import {scheduleTextNow} from "@agenta/entity-ui/schedule-text"
import {createT, getActiveLanguage} from "@agenta/i18n"
import approvalCardCatalog from "@agenta/i18n/catalogs/chat.approvalCard"
import {asRecord} from "@agenta/shared/utils"

import type {ApprovalPreview, ApprovalPreviewItem} from "../../skin/types"

import {oneLine} from "./approvalText"

const tNow = createT(approvalCardCatalog)

/** The lines of a file's content the card shows. */
const CONTENT_LINES = 3

const stringField = (value: unknown, field: string): string | undefined => {
    const found = asRecord(value)?.[field]
    return typeof found === "string" && found.trim() ? found.trim() : undefined
}

/** The agent's name once the host looked it up; until then the slug the call named. */
const agentLabel = (agentName: string | undefined, agentRef: string) => agentName ?? agentRef

/** The first message text the run gets, when `inputs_fields.messages` names one literally. */
const firstMessage = (data: Record<string, unknown> | null): string | undefined => {
    const messages = asRecord(data?.inputs_fields)?.messages
    if (!Array.isArray(messages)) return undefined
    for (const message of messages) {
        const content = stringField(message, "content")
        if (content) return content
    }
    return undefined
}

/** "every day at 08:00 UTC" inside a sentence. A day name keeps its capital, and so does German. */
const whenInSentence = (cron: string): string => {
    const text = scheduleTextNow()
    const phrase = describeSchedule(cron, text)
    const startsWithDay = [0, 1, 2, 3, 4, 5, 6].some((day) => phrase.startsWith(text.dayShort(day)))
    return startsWithDay || getActiveLanguage() === "de-DE"
        ? phrase
        : phrase.charAt(0).toLowerCase() + phrase.slice(1)
}

export const describeCreateAgentSchedule = (
    input: unknown,
    _manifest?: unknown,
    _appName?: string,
    _changePreview?: unknown,
    agentName?: string,
): ApprovalPreview | null => {
    const agentRef = stringField(input, "agent")
    const data = asRecord(asRecord(input)?.data)
    const cron = stringField(data, "schedule")
    if (!agentRef || !cron) return null
    const items: ApprovalPreviewItem[] = []
    const name = stringField(input, "name")
    if (name) items.push({title: tNow("chat.approvalCard.itemName"), detail: oneLine(name)})
    const message = firstMessage(data)
    if (message) {
        items.push({title: tNow("chat.approvalCard.startSessionMessage"), detail: oneLine(message)})
    }
    return {
        sentence: tNow("chat.approvalCard.createAgentSchedule", {
            agent: agentLabel(agentName, agentRef),
            // An expression `describeSchedule` cannot word comes back as it is.
            when: whenInSentence(cron),
        }),
        items,
        agentRef,
    }
}

export const describeCreateAgentSubscription = (
    input: unknown,
    _manifest?: unknown,
    _appName?: string,
    _changePreview?: unknown,
    agentName?: string,
): ApprovalPreview | null => {
    const agentRef = stringField(input, "agent")
    const eventKey = stringField(asRecord(input)?.data, "event_key")
    if (!agentRef || !eventKey) return null
    // `name` is optional on the call; the event names the trigger then.
    const name = stringField(input, "name") ?? eventKey
    return {
        sentence: tNow("chat.approvalCard.createAgentSubscription", {
            agent: agentLabel(agentName, agentRef),
            name: oneLine(name),
        }),
        items: [{title: tNow("chat.approvalCard.itemEvent"), detail: eventKey}],
        agentRef,
    }
}

/** The first lines of a file's text, for the message box. */
const contentLines = (content: unknown): string =>
    typeof content === "string"
        ? content
              .split("\n")
              .map((line) => line.trim())
              .filter(Boolean)
              .slice(0, CONTENT_LINES)
              .join("\n")
        : ""

/** `write_drive`: the file and what it will hold; the path alone tells the person nothing. */
export const describeWriteDrive = (input: unknown): ApprovalPreview | null => {
    const path = stringField(input, "path")
    if (!path) return null
    if (stringField(input, "action") === "delete") {
        return {sentence: tNow("chat.approvalCard.deleteVolumeFile", {path}), items: []}
    }
    const lines = contentLines(asRecord(input)?.text)
    return {
        sentence: tNow("chat.approvalCard.writeVolumeFile", {path}),
        items: lines ? [{title: tNow("chat.approvalCard.itemContent"), detail: lines}] : [],
    }
}

export const describeWriteAgentFile = (
    input: unknown,
    _manifest?: unknown,
    _appName?: string,
    _changePreview?: unknown,
    agentName?: string,
): ApprovalPreview | null => {
    const agentRef = stringField(input, "agent")
    const path = stringField(input, "path")
    if (!agentRef || !path) return null
    const lines = contentLines(asRecord(input)?.content)
    return {
        sentence: tNow("chat.approvalCard.writeAgentFile", {
            agent: agentLabel(agentName, agentRef),
            path,
        }),
        items: lines ? [{title: tNow("chat.approvalCard.itemContent"), detail: lines}] : [],
        agentRef,
    }
}
