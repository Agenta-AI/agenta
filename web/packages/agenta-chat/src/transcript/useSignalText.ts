import {useIntegrationIdentity} from "@agenta/entity-ui/clientTools"
import {useT} from "@agenta/i18n"
import chatActivityCatalog from "@agenta/i18n/catalogs/chat.activity"
import chatTranscriptCatalog from "@agenta/i18n/catalogs/chat.transcript"
import type {AgentActivityFormat} from "@agenta/ui/components/presentational"
import type {ToolUIPart} from "ai"

import {stageWords} from "../assets/startupPhases"
import {useAgentDisplayName} from "../hooks/useAgentDisplayName"
import {useStageWord} from "../hooks/useStageWord"
import {partToolName, type ActivityStep} from "../model"
import type {SignalWords, TurnWait} from "../model/turnSignal"
import {resolveToolDisplay, stepPhrase, type ResolvedToolDisplay} from "../skin"
import type {ActivityIcon} from "../skin/types"

/** The English words `stageWords` hands out, by the catalog key that says them in any language. */
const STAGE_WORD_KEYS = {
    Working: "chat.activity.working",
    Thinking: "chat.activity.thinking",
    "Still working": "chat.activity.stillWorking",
    Sending: "chat.activity.sending",
    "Getting things ready": "chat.activity.gettingReady",
    "Starting the sandbox": "chat.activity.startingSandbox",
    "Setting up the environment": "chat.activity.settingUpEnvironment",
    "Loading details": "chat.activity.loadingDetails",
    "Preparing the workspace": "chat.activity.preparingWorkspace",
    "Almost there": "chat.activity.almostThere",
    "Opening the agent session": "chat.activity.openingSession",
    "Starting the agent": "chat.activity.startingAgent",
    "Still starting up": "chat.activity.stillStarting",
} as const

const isStageWord = (word: string): word is keyof typeof STAGE_WORD_KEYS =>
    Object.hasOwn(STAGE_WORD_KEYS, word)

/** The dots' motion for a step's glyph; anything unlisted reads as a plain tool call. */
const ICON_FORMAT: Partial<Record<ActivityIcon, AgentActivityFormat>> = {
    "file-search": "searching",
    "web-search": "searching",
    "web-fetch": "searching",
    "tool-search": "searching",
    subtask: "subagents",
    agent: "subagents",
    "session-start": "subagents",
    "session-wait": "subagents",
    "task-list": "planning",
    test: "evaluating",
    runs: "evaluating",
    annotation: "evaluating",
    "file-write": "writing",
}

const displayOf = (
    part: ToolUIPart,
    names: {app?: string; agent?: string} = {},
): ResolvedToolDisplay =>
    resolveToolDisplay(partToolName(part), part.input, names.app, undefined, names.agent)

const askedField = (part: ToolUIPart, key: string): string | undefined => {
    const input: unknown = part.input
    if (typeof input !== "object" || input === null || !(key in input)) return undefined
    const value = (input as Record<string, unknown>)[key]
    return typeof value === "string" && value.trim() ? value.trim() : undefined
}

const partOf = (words: SignalWords): ToolUIPart | null => {
    if (words.kind === "step" && words.step.kind !== "thought") return words.step.part
    if (words.kind === "wait" && words.wait.on === "connection") return words.wait.part
    return null
}

export interface SignalText {
    text: string
    format: AgentActivityFormat
}

/** Says a signal's words in the reader's language. */
export const useSignalText = (words: SignalWords, since: number | null = null): SignalText => {
    const t = useT(chatTranscriptCatalog)
    const tActivity = useT(chatActivityCatalog)
    const stage = words.kind === "stage" ? words.stage : null
    const stageWord = useStageWord(stageWords(stage), words.kind === "stage", since)
    const part = partOf(words)
    const named = part ? displayOf(part) : null
    const agent = useAgentDisplayName(named?.agentRef)
    const identity = useIntegrationIdentity(named?.sourceKey ?? "")
    const app = named?.sourceKey ? identity.label : undefined

    const waitText = (wait: TurnWait): string => {
        switch (wait.on) {
            case "approval":
                return t("chat.transcript.approval")
            case "questions":
                return t("chat.transcript.questions")
            case "connection":
                return app
                    ? t("chat.transcript.connection", {app})
                    : t("chat.transcript.connectionPlain")
            case "secret": {
                const name = askedField(wait.part, "env_var") ?? askedField(wait.part, "name")
                return name ? t("chat.transcript.secret", {name}) : t("chat.transcript.secretPlain")
            }
            case "model_setup":
                return t("chat.transcript.modelSetup")
            case "model_check":
                return t("chat.transcript.modelCheck")
            default: {
                const unreachable: never = wait
                return unreachable
            }
        }
    }

    const stepText = (step: ActivityStep): SignalText => {
        if (step.kind === "thought")
            return {text: tActivity("chat.activity.thinking"), format: "thinking"}
        const display = displayOf(step.part, {app, agent})
        return {
            text: stepPhrase(display, "running"),
            format: ICON_FORMAT[display.icon] ?? "tool",
        }
    }

    switch (words.kind) {
        case "stage":
            return {
                text: isStageWord(stageWord) ? tActivity(STAGE_WORD_KEYS[stageWord]) : stageWord,
                format: "working",
            }
        case "step":
            return stepText(words.step)
        case "wait":
            return {text: waitText(words.wait), format: "working"}
        case "working":
            return {text: tActivity("chat.activity.working"), format: "working"}
        case "writing":
            return {text: t("chat.transcript.writing"), format: "writing"}
        case "stopping":
            return {text: t("chat.transcript.stopping"), format: "working"}
        case "stoppingForMessage":
            return {text: t("chat.transcript.stoppingForMessage"), format: "working"}
        case "reconnecting":
            return {text: t("chat.transcript.reconnecting"), format: "working"}
        case "worked":
            return {text: tActivity("chat.activity.worked"), format: "working"}
        case "stopped":
            return {text: t("chat.transcript.stopped"), format: "working"}
        case "interrupted":
            return {text: t("chat.transcript.interrupted"), format: "working"}
        case "failed":
            return {text: t("chat.transcript.failed"), format: "working"}
        default: {
            const unreachable: never = words
            return unreachable
        }
    }
}
