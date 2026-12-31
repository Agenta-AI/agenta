/**
 * Skin registration store + resolvers.
 *
 * The store starts EMPTY. A skin (the desktop's `assets/toolDisplay.ts`, mobile's shadcn skin)
 * calls `registerChatSkin` to contribute client-tool widgets, approval bodies, and per-tool display
 * overrides.
 *
 * The tool-display half is more than a store: it is THE place a raw runtime tool name (AI SDK part)
 * becomes what the chat UI shows, for every host. Resolution order: registered override →
 * built-in default → name-shape heuristics (`mcp__…`/`mcp.…`, gateway double-underscore forms) →
 * argument-shape classifier (shell/file) → title-cased raw name. Grow `DEFAULT_TOOL_DISPLAY` for
 * platform special cases; nothing here is load-bearing for unknown tools, and raw names stay
 * reachable via tooltips and Build mode.
 */
import {PATH_KEYS} from "@agenta/entities/session"
import {parseGatewayToolName} from "@agenta/entities/workflow/commitDiff"
import {formatList, createT, getActiveLanguage} from "@agenta/i18n"
import chatActivityCatalog from "@agenta/i18n/catalogs/chat.activity"
import toolActivityCatalog from "@agenta/i18n/catalogs/chat.toolActivity"
import {canonicalClientToolName} from "@agenta/shared/clientTools"
import {SHIPPED_TOOL_NAMES} from "@agenta/shared/shippedTools"

import {readableCommand} from "../assets/shellCommand"
import {agentCallTarget, summarizeAgentCall} from "../model/approvalDescribers/describeAgentChanges"
import {toolOutputRecord} from "../model/changeCallState"

import type {
    ActivityIcon,
    ApprovalDescriber,
    ChatSkinRegistration,
    ClientToolMeta,
    ClientToolWidget,
    ResolvedToolDisplay,
    ToolActivity,
    ToolDisplayEntry,
    ToolKind,
} from "./types"

interface RegistrationStore {
    clientTools: {
        byRenderKind: Record<string, ClientToolWidget>
        byToolName: Record<string, ClientToolWidget>
    }
    approvals: Record<string, ApprovalDescriber>
    toolDisplay: Record<string, ToolDisplayEntry>
    appHints: Set<string>
}

const store: RegistrationStore = {
    clientTools: {byRenderKind: {}, byToolName: {}},
    approvals: {},
    toolDisplay: {},
    appHints: new Set(),
}

/**
 * Merge a skin's contribution into the shared store. Merge semantics: per key, the LATEST
 * registration wins (a later call's entry overwrites an earlier call's entry for the same key);
 * keys the new registration doesn't mention are left untouched. Registering `{}` or omitting a
 * sub-map is a no-op for that sub-map.
 */
/** Bumped on every registration, so a row resolved before a skin arrived can resolve again. */
let skinVersion = 0
const skinListeners = new Set<() => void>()

export const subscribeChatSkin = (listener: () => void): (() => void) => {
    skinListeners.add(listener)
    return () => skinListeners.delete(listener)
}

export const getChatSkinVersion = (): number => skinVersion

export const registerChatSkin = (skin: ChatSkinRegistration): void => {
    skinVersion += 1
    skinListeners.forEach((listener) => listener())
    if (skin.clientTools?.byRenderKind) {
        Object.assign(store.clientTools.byRenderKind, skin.clientTools.byRenderKind)
    }
    if (skin.clientTools?.byToolName) {
        Object.assign(store.clientTools.byToolName, skin.clientTools.byToolName)
    }
    if (skin.approvals) Object.assign(store.approvals, skin.approvals)
    if (skin.toolDisplay) {
        for (const [name, entry] of Object.entries(skin.toolDisplay)) {
            store.toolDisplay[name.toLowerCase()] = entry
        }
    }
    for (const slug of skin.appHints ?? []) store.appHints.add(slug.toLowerCase())
}

/** The connected app a bare name carries as one of its words, if any. */
const hintedApp = (canonical: string): string | undefined =>
    canonical
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .find((word) => word && store.appHints.has(word))

/**
 * Resolve the widget for a client tool, or `undefined` when none is registered. Same precedence as
 * OSS `resolveClientToolHandler`: `render.kind` first (the finer dispatch axis), then `toolName`.
 */
export const resolveClientToolWidget = (
    meta: Pick<ClientToolMeta, "toolName" | "renderKind">,
    /** Built-ins to fall back on, passed as a VALUE by the dispatcher. See the note on
     * `clientToolWidgets` in @agenta/entity-ui: registration alone is a side effect and gets
     * tree-shaken across a `sideEffects: false` package boundary. */
    fallback?: ChatSkinRegistration["clientTools"],
): ClientToolWidget | undefined => {
    // An explicit `render.kind` is answered on that axis or not at all: reinterpreting an unknown
    // kind by tool name renders the wrong widget for a payload that deliberately asked for another.
    if (meta.renderKind !== undefined)
        return (
            store.clientTools.byRenderKind[meta.renderKind] ??
            fallback?.byRenderKind?.[meta.renderKind]
        )
    // Canonicalized: the wire name is `__ag__request_input` (or the harness's `mcp__…` wrapping)
    // while the registry is keyed on the bare `request_input`. Matching raw made this whole axis
    // dead, so a transcript persisted before the sibling `data-render` part existed resolved to
    // `UnhandledClientTool` and auto-settled "not handled by this client".
    const name = canonicalToolName(meta.toolName)
    return store.clientTools.byToolName[name] ?? fallback?.byToolName?.[name]
}

/** Whether this client tool has a dedicated widget registered (used to route known tools in every
 * state, mirroring OSS `hasClientToolWidget`). */
export const hasClientToolWidget = (
    meta: Pick<ClientToolMeta, "toolName" | "renderKind">,
    fallback?: ChatSkinRegistration["clientTools"],
): boolean => resolveClientToolWidget(meta, fallback) !== undefined

/** The describer registered for a tool, or `undefined` when the generic one should run. */
export const resolveApprovalDescriber = (toolName: string): ApprovalDescriber | undefined =>
    store.approvals[toolName]

const isRecord = (value: unknown): value is Record<string, unknown> =>
    Boolean(value && typeof value === "object" && !Array.isArray(value))

const stringAt = (value: unknown): string | undefined =>
    typeof value === "string" && value ? value : undefined

/** What a tool search is about: the app it named, else the one app its matches belong to. Null when
 * it named no app and found nothing. */
export const searchedApp = (input: unknown, output: unknown): {slug?: string} | null => {
    const named = isRecord(input) ? stringAt(input.integration) : undefined
    if (named) return {slug: named}
    const result = toolOutputRecord(output)
    const hits = [result?.results, result?.capabilities].flatMap((list) =>
        Array.isArray(list) ? list.filter(isRecord) : [],
    )
    const slugs = hits.flatMap(
        ({integration, tool}) =>
            stringAt(integration) ?? stringAt(isRecord(tool) ? tool.integration : undefined) ?? [],
    )
    if (!slugs.length) return null
    return slugs.every((slug) => slug === slugs[0]) ? {slug: slugs[0]} : {}
}

/** The platform tool name behind a harness wrapper. Re-exported from @agenta/shared so
 * @agenta/playground can key on the same rule without importing this package (that direction closes
 * a workspace cycle). See `canonicalClientToolName` for the full contract. */
export const canonicalToolName = canonicalClientToolName

const tNow = createT(toolActivityCatalog)

/** Verbs for `verb noun` tool names. Closed on purpose: an unknown verb keeps its plain label
 * rather than reading as "Getted". Each has a `<verb>Running` and a `<verb>Done` text. */
const NAME_VERBS = [
    "add",
    "annotate",
    "archive",
    "assign",
    "cancel",
    "close",
    // Plain English beats the git term for a reader who never asked about revisions: "Saved".
    "commit",
    "copy",
    "create",
    "delete",
    "discover",
    "download",
    "fetch",
    "find",
    "get",
    "list",
    "move",
    "open",
    "pause",
    "post",
    "query",
    "read",
    "remove",
    "rename",
    "reply",
    "request",
    "resume",
    "run",
    "search",
    "send",
    "set",
    "start",
    "stop",
    "test",
    "update",
    "upload",
    "write",
] as const

type NameVerb = (typeof NAME_VERBS)[number]
/** The name verbs plus the ones only the harness builtins use. */
type VerbId = NameVerb | "edit" | "lookFor" | "listing" | "updateIts"

const NAME_VERB_SET: ReadonlySet<string> = new Set(NAME_VERBS)
const isNameVerb = (word: string): word is NameVerb => NAME_VERB_SET.has(word)

/** Verbs that already carry their preposition ("Searched for"), so a query follows them bare. */
const PREPOSITION_VERBS: ReadonlySet<VerbId> = new Set(["discover", "query"])

/** A verb in both tenses, in the reader's language. */
const verbForms = (id: VerbId): ToolActivity => ({
    running: tNow(`chat.toolActivity.${id}Running`),
    done: tNow(`chat.toolActivity.${id}Done`),
})

/** Verbs that reach their object through a preposition ("search for"). English keeps it in the
 * verb; German has to put it before the object, ahead of the done verb ("nach Triggern gesucht"),
 * so these verbs take their own frame. */
const SEARCH_VERBS: ReadonlySet<VerbId> = new Set(["discover", "lookFor"])

/** A verb and what it acts on; the language decides the order. */
const withObject = (id: VerbId, object: string): ToolActivity => {
    const verb = verbForms(id)
    return SEARCH_VERBS.has(id)
        ? {
              running: tNow("chat.toolActivity.withSearchObjectRunning", {
                  verb: verb.running,
                  object,
              }),
              done: tNow("chat.toolActivity.withSearchObjectDone", {verb: verb.done, object}),
          }
        : {
              running: tNow("chat.toolActivity.withObjectRunning", {verb: verb.running, object}),
              done: tNow("chat.toolActivity.withObjectDone", {verb: verb.done, object}),
          }
}

/** Where the object goes in a frame. */
const OBJECT_SLOT = "{{object}}"

/** The verb forms and the sentence around their object, so a row can set the object apart. */
const verbParts = (id: VerbId): {verb: ToolActivity; frame: ToolActivity} => ({
    verb: verbForms(id),
    frame: withObject(id, OBJECT_SLOT),
})

/** The frame of a verb a skin registered. The skin's sentence opens with that verb in every
 * language, so the frame does too; the catalog's word order would not match the skin's words. */
const registeredFrame = (verb: ToolActivity): ToolActivity => ({
    running: `${verb.running} ${OBJECT_SLOT}`,
    done: `${verb.done} ${OBJECT_SLOT}`,
})

/** A verb with nothing after it leads the row, so it starts with a capital ("Gelesen"). */
const capitalized = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1)

type SentenceId =
    | "runCommand"
    | "readAgent"
    | "createAgent"
    | "editAgent"
    | "testAgent"
    | "searchTools"
    | "searchAppTools"
    | "connectApp"
    | "askAnswers"
    | "askSecret"
    | "editFile"
    | "lookForFiles"
    | "searchFiles"
    | "listFiles"
    | "readFile"
    | "runSubtask"
    | "updateTaskList"
    | "fetchPage"
    | "searchWeb"
    | "writeFile"
    | "writeVolume"

const sentence = (id: SentenceId, values?: Record<string, string>): ToolActivity => ({
    running: tNow(`chat.toolActivity.${id}Running`, values),
    done: tNow(`chat.toolActivity.${id}Done`, values),
})

const tActivity = createT(chatActivityCatalog)

/** The agent's name in the first line of a session tool's marked result:
 * `[Update from child session <id> (<agent>). ...` or `[Read of session <id> (<agent>). ...`. */
const SESSION_RESULT_HEADER =
    /^\[(?:Update from child session|Read of session) \S+ \(([^()\n]+)\)\./

const sessionAgentName = (output: unknown): string | undefined =>
    typeof output === "string" ? SESSION_RESULT_HEADER.exec(output)?.[1]?.trim() : undefined

/** The other session as the row names it: by its agent once the result names one. */
const sessionLabel = (output: unknown): string => {
    return sessionAgentName(output) ?? tNow("chat.toolActivity.aSession")
}

/** The session tools act on ANOTHER session, which the glossary's "this chat" would misname. A
 * failed call reads as failed, never as a call still starting. */
const withFailure = (activity: ToolActivity): ToolActivity => ({
    ...activity,
    failed: tActivity("chat.activity.actionFailed", {action: activity.running}),
})

/** The slug or id of the agent a `start_session` call names. */
const startSessionAgentRef = (input: unknown): string | undefined => {
    const agent = isRecord(input) ? input.agent : undefined
    return typeof agent === "string" && agent.trim() ? agent.trim() : undefined
}

/** The call names its agent by a slug or an id, never by its name: the row shows the name the
 * result gives, else the name the host looked up, else "an agent". A refusal names no agent. */
const describeStartSession = (
    _input: unknown,
    output: unknown,
    agentName?: string,
): ToolActivity => {
    const agent = sessionAgentName(output) ?? agentName ?? tNow("chat.toolActivity.termWorkflow")
    return {
        running: tNow("chat.toolActivity.startSessionRunning", {agent}),
        done: tNow("chat.toolActivity.startSessionDone", {agent}),
        failed: tNow("chat.toolActivity.startSessionFailed", {agent}),
    }
}

/** A skill is named by its slug. */
const describeSkill = (input: unknown): ToolActivity | undefined => {
    const name = isRecord(input) && typeof input.skill === "string" ? input.skill.trim() : ""
    return name
        ? {
              running: tNow("chat.toolActivity.useSkillRunning", {name}),
              done: tNow("chat.toolActivity.useSkillDone", {name}),
          }
        : undefined
}

const describeSendSessionMessage = (_input: unknown, output: unknown): ToolActivity => {
    const session = sessionLabel(output)
    return {
        running: tNow("chat.toolActivity.sendSessionRunning", {session}),
        done: tNow("chat.toolActivity.sendSessionDone", {session}),
        failed: tNow("chat.toolActivity.sendSessionFailed", {session}),
    }
}

/** The local time a wake-up runs, with the date when it is not today. */
const wakeupTime = (runAt: string | undefined): string | null => {
    const date = runAt ? new Date(runAt) : null
    if (!date || Number.isNaN(date.getTime())) return null
    const today = date.toDateString() === new Date().toDateString()
    return new Intl.DateTimeFormat(getActiveLanguage(), {
        ...(today ? {} : {month: "short", day: "numeric"}),
        hour: "2-digit",
        minute: "2-digit",
    }).format(date)
}

/** The time comes from the result (the server rounds it up to the minute), else from
 * `run_at` in the call while it runs. */
const describeSetWakeup = (input: unknown, output: unknown): ToolActivity => {
    const time = wakeupTime(
        stringAt(toolOutputRecord(output)?.run_at) ||
            (isRecord(input) && stringAt(input.run_at)) ||
            undefined,
    )
    return withFailure(
        time
            ? {
                  running: tNow("chat.toolActivity.setWakeupAtRunning", {time}),
                  done: tNow("chat.toolActivity.setWakeupAtDone", {time}),
              }
            : {
                  running: tNow("chat.toolActivity.setWakeupRunning"),
                  done: tNow("chat.toolActivity.setWakeupDone"),
              },
    )
}

const describeWaitForSessions = (input: unknown): ToolActivity => {
    const ids = isRecord(input) && Array.isArray(input.session_ids) ? input.session_ids : []
    const count = Math.max(ids.length, 1)
    return withFailure({
        running: tNow("chat.toolActivity.waitSessionsRunning", {count}),
        done: tNow("chat.toolActivity.waitSessionsDone", {count}),
    })
}

const describeCancelSession = (_input: unknown, output: unknown): ToolActivity => {
    const session = sessionLabel(output)
    const nothing = toolOutputRecord(output)?.cancel_requested === false
    return {
        running: tNow("chat.toolActivity.cancelSessionRunning", {session}),
        done: nothing
            ? capitalized(tNow("chat.toolActivity.cancelSessionNothingDone", {session}))
            : tNow("chat.toolActivity.cancelSessionDone", {session}),
        failed: tNow("chat.toolActivity.cancelSessionFailed", {session}),
    }
}

const describeReadSession = (_input: unknown, output: unknown): ToolActivity => {
    const session = sessionLabel(output)
    return {
        running: tNow("chat.toolActivity.readSessionRunning", {session}),
        done: tNow("chat.toolActivity.readSessionDone", {session}),
        failed: tNow("chat.toolActivity.readSessionFailed", {session}),
    }
}

/** A built-in entry names its sentence and verb; the text is looked up when a row resolves, so it
 * is in the language the reader has chosen at that moment. */
type DefaultEntry = ToolDisplayEntry & {sentence?: SentenceId; verbId?: VerbId}

/** The agent a builder tool on another agent reports it acted on; nothing before the result. */
const resultAgentName = (_input: unknown, output: unknown): string | null => {
    const agent = toolOutputRecord(output)?.agent
    return (isRecord(agent) && stringAt(agent.name)) || null
}

/** An entry as the resolver reads it: a built-in one also carries its verb's frame. */
type LookedUpEntry = ToolDisplayEntry & {frame?: ToolActivity}

const inLanguage = ({sentence: id, verbId, ...entry}: DefaultEntry): LookedUpEntry =>
    id ? {...entry, activity: sentence(id), ...(verbId ? verbParts(verbId) : {})} : entry

/** One shell entry for every harness's name for it. */
const SHELL: DefaultEntry = {kind: "shell", icon: "terminal", sentence: "runCommand", verbId: "run"}

/** A search says which app it looked in, never a tool it found: that tool did not run. */
const TOOL_SEARCH: DefaultEntry = {
    icon: "tool-search",
    app: (input, output) => searchedApp(input, output) ?? {},
    activity: (app) => (app ? sentence("searchAppTools", {app}) : sentence("searchTools")),
}

/** Special cases, keyed by lowercased canonical wire name. Platform ops are `verb_noun`, so the
 * verb table and glossary derive them — only the few whose derived text would be wrong are here. */
const DEFAULT_TOOL_DISPLAY: Record<string, DefaultEntry> = {
    // `commit_revision` derives fine; it is here only for the commit-message summary.
    commit_revision: {
        summary: (input) => {
            const commit =
                isRecord(input) && isRecord(input.workflow_revision)
                    ? input.workflow_revision
                    : null
            return typeof commit?.message === "string" && commit.message ? commit.message : null
        },
    },
    // The agent tools act on ANOTHER agent, which the glossary's "the agent" would misname as
    // this one. Each settled row names that agent.
    read_agent_config: {
        sentence: "readAgent",
        verbId: "read",
        summary: (input, output) => agentCallTarget(input, output) ?? null,
    },
    create_agent: {sentence: "createAgent", verbId: "create", summary: summarizeAgentCall},
    edit_agent_config: {sentence: "editAgent", verbId: "commit", summary: summarizeAgentCall},
    // The builder's tools on another agent read like the agent's own tool ("Created a schedule");
    // the settled row names the other agent.
    create_agent_schedule: {
        activity: () => parseShape("create_schedule", undefined, true).activity?.activity,
        summary: resultAgentName,
    },
    create_agent_subscription: {
        activity: () => parseShape("create_subscription", undefined, true).activity?.activity,
        summary: resultAgentName,
    },
    write_agent_file: {
        icon: "file-write",
        sentence: "writeFile",
        verbId: "write",
        summary: resultAgentName,
    },
    // "Wrote a volume" reads as if the volume were the thing written; the op writes a file into one.
    write_drive: {sentence: "writeVolume"},
    start_session: {
        icon: "session-start",
        describe: describeStartSession,
        agentRef: startSessionAgentRef,
    },
    send_session_message: {icon: "session-message", describe: describeSendSessionMessage},
    set_wakeup: {describe: describeSetWakeup},
    wait_for_sessions: {icon: "session-wait", describe: describeWaitForSessions},
    cancel_session: {icon: "session-cancel", describe: describeCancelSession},
    read_session: {icon: "session-read", describe: describeReadSession},
    // "Tested a run" misses the point — the run IS the agent under test.
    test_run: {sentence: "testAgent", verbId: "test"},
    discover_tools: TOOL_SEARCH,
    // The runtime pair every connected agent gets (SDK `platform/gateway.py`).
    search_tools: TOOL_SEARCH,
    run_tool: {
        kind: "gateway",
        app: (input) =>
            isRecord(input)
                ? {slug: stringAt(input.integration), action: stringAt(input.tool)}
                : {},
    },
    // These two prompt the user, so they are written from the reader's side, not the agent's. The
    // running form says the run is blocked on the reader, which "Asking" left implicit.
    request_connection: {
        icon: "connect",
        app: (input) => ({slug: isRecord(input) ? stringAt(input.integration) : undefined}),
        activity: (app) => sentence("connectApp", {app: app ?? tNow("chat.toolActivity.anApp")}),
    },
    request_input: {sentence: "askAnswers", icon: "ask"},
    request_secret: {sentence: "askSecret", icon: "secret"},

    // Harness builtins. Claude title-cases them, Pi lowercases them; the key is lowercased.
    bash: SHELL,
    // The sandbox agent's shell goes by "Terminal".
    terminal: SHELL,
    shell: SHELL,
    edit: {kind: "file", icon: "file-write", sentence: "editFile", verbId: "edit"},
    find: {kind: "file", icon: "file-list", sentence: "lookForFiles", verbId: "lookFor"},
    glob: {kind: "file", icon: "file-list", sentence: "lookForFiles", verbId: "lookFor"},
    grep: {kind: "file", icon: "file-search", sentence: "searchFiles", verbId: "discover"},
    ls: {kind: "file", icon: "file-list", sentence: "listFiles", verbId: "listing"},
    read: {kind: "file", icon: "file-read", sentence: "readFile", verbId: "read"},
    skill: {describe: describeSkill},
    task: {icon: "subtask", sentence: "runSubtask", verbId: "run"},
    todowrite: {icon: "task-list", sentence: "updateTaskList", verbId: "updateIts"},
    webfetch: {icon: "web-fetch", sentence: "fetchPage", verbId: "fetch"},
    websearch: {icon: "web-search", sentence: "searchWeb", verbId: "search"},
    write: {kind: "file", icon: "file-write", sentence: "writeFile", verbId: "write"},
}

/** Platform-op glyphs by canonical name; a family (`*_schedule`) shares one. Closed set. */
const PLATFORM_ICONS: Record<string, ActivityIcon> = {
    annotate_trace: "annotation",
    commit_revision: "commit",
    create_agent: "agent",
    edit_agent_config: "commit",
    list_agents: "agent",
    read_agent_config: "config",
    discover_tools: "tool-search",
    search_tools: "tool-search",
    discover_triggers: "trigger",
    list_connections: "connections",
    list_deliveries: "deliveries",
    query_spans: "runs",
    query_workflows: "runs",
    read_config: "config",
    rename_agent: "rename",
    rename_session: "rename",
    set_wakeup: "schedule",
    test_run: "test",
    test_subscription: "test",
}

const ICON_FAMILIES: [RegExp, ActivityIcon][] = [
    [/_schedules?$/, "schedule"],
    [/_subscriptions?$/, "trigger"],
]

const KIND_ICONS: Record<ToolKind, ActivityIcon> = {
    gateway: "gateway",
    mcp: "mcp",
    platform: "platform",
    shell: "terminal",
    file: "file-read",
}

/** Kind first, name second: only the ops and families listed above refine their kind's glyph. */
export const resolveActivityIcon = (kind: ToolKind, canonical: string): ActivityIcon => {
    const key = canonical.toLowerCase()
    const named = PLATFORM_ICONS[key] ?? ICON_FAMILIES.find(([test]) => test.test(key))?.[1]
    return named ?? KIND_ICONS[kind]
}

/** Our internal nouns in the product's words, article included ("the agent", "changes"). Ours
 * only: a Stripe subscription is a subscription, not a trigger. A session has exactly one agent,
 * so `agent` is "the agent", never "an agent". */
const PLATFORM_TERMS = {
    agent: "chat.toolActivity.termAgent",
    agents: "chat.toolActivity.termWorkflows",
    // Drives were renamed volumes; the ops keep their wire names (`create_drive`, `list_agent_drives`).
    "agent drives": "chat.toolActivity.termAgentDrives",
    "channel destinations": "chat.toolActivity.termChannelDestinations",
    "channel message": "chat.toolActivity.termChannelMessage",
    "channel messages": "chat.toolActivity.termChannelMessages",
    config: "chat.toolActivity.termConfig",
    connections: "chat.toolActivity.termConnections",
    deliveries: "chat.toolActivity.termDeliveries",
    drive: "chat.toolActivity.termDrive",
    drives: "chat.toolActivity.termDrives",
    revision: "chat.toolActivity.termRevision",
    schedule: "chat.toolActivity.termSchedule",
    schedules: "chat.toolActivity.termSchedules",
    skill: "chat.toolActivity.termSkill",
    session: "chat.toolActivity.termSession",
    sessions: "chat.toolActivity.termSessions",
    span: "chat.toolActivity.termSpan",
    spans: "chat.toolActivity.termSpans",
    subscription: "chat.toolActivity.termSubscription",
    subscriptions: "chat.toolActivity.termSubscriptions",
    tool: "chat.toolActivity.termTool",
    tools: "chat.toolActivity.termTools",
    trace: "chat.toolActivity.termTrace",
    // Only `discover_triggers` says it, after "search for": German puts it in the dative.
    triggers: "chat.toolActivity.termTriggers",
    workflow: "chat.toolActivity.termWorkflow",
    workflows: "chat.toolActivity.termWorkflows",
} as const

/** The glossary term for an object word, or undefined. The word is data, so own keys only. */
const platformTerm = (word: string, afterSearchVerb: boolean): string | undefined => {
    if (!Object.hasOwn(PLATFORM_TERMS, word)) return undefined
    // German puts the term in the dative after "nach"; a direct object takes the plain form.
    if (afterSearchVerb && word === "tools") return tNow("chat.toolActivity.termToolsSearch")
    return tNow(PLATFORM_TERMS[word as keyof typeof PLATFORM_TERMS])
}

/** "a issue" → "an issue": English picks the article by the first word's vowel sound, near
 * enough for a one-word object. Other languages show the noun alone. */
const withArticle = (firstWord: string, noun: string): string =>
    "aeiou".includes(firstWord[0]?.toLowerCase())
        ? tNow("chat.toolActivity.nounWithAn", {noun})
        : tNow("chat.toolActivity.nounWithA", {noun})

/** Keeps "file" out of "googledrive" while letting "calendar" out of "googlecalendar". */
const SLUG_ECHO_MIN_LENGTH = 5

/** Whether a word names the app, by catalog word ("Google Calendar") or squashed slug. */
const appWordTest = (appName: string): ((word: string) => boolean) => {
    const appWords = new Set(appName.toLowerCase().split(/\s+/).filter(Boolean))
    const squashed = appName.toLowerCase().replace(/[^a-z0-9]/g, "")
    return (word) =>
        appWords.has(word) || (word.length >= SLUG_ECHO_MIN_LENGTH && squashed.includes(word))
}

const echoesApp = (object: string, appName: string): boolean =>
    object.toLowerCase().split(/\s+/).filter(Boolean).some(appWordTest(appName))

interface BuiltActivity {
    activity: ToolActivity
    /** Whether the app name ended up inside the sentence. When it did not, the chip must show it. */
    namedApp: boolean
    /** The verb forms the sentence opens with, so a row can set the rest apart. */
    verb?: ToolActivity
    /** The sentence around its object, with `{{object}}` left in; set with a built-in verb. */
    frame?: ToolActivity
    /** One thing the verb acts on, with no article, so a count can take its place. */
    single?: {verb: VerbId; noun: string}
}

const ARTICLES = new Set(["a", "an", "the"])

/** The verb in an action name and its object. Catalog actions are often noun-first
 * ("Events list"), and those read with no tense at all unless the tail is checked too. */
const splitVerb = (label: string, appName?: string): {verb: NameVerb; rest: string[]} | null => {
    const words = label.split(" ").filter(Boolean)
    if (!words.length) return null
    const first = words[0].toLowerCase()
    if (isNameVerb(first)) return {verb: first, rest: words.slice(1)}
    if (words.length < 2) return null
    const last = words[words.length - 1].toLowerCase()
    if (!isNameVerb(last)) return null
    // Title case gave the first word a capital only for leading the phrase, and mid-sentence that
    // is wrong. An app's own name is the exception, and it takes the catalog's spelling.
    const head = appName && appWordTest(appName)(first) ? appName : first
    return {verb: last, rest: [head, ...words.slice(1, -1)]}
}

/** Verbs a query may lend, so a run of searches is not eight identical rows. Read-only on
 * purpose: a query is what the agent looked for, so "send" would claim a send that never happened. */
const QUERY_VERBS: ReadonlySet<NameVerb> = new Set([
    "discover",
    "fetch",
    "find",
    "get",
    "list",
    "query",
    "read",
    "search",
])

/** The query's own verb and what follows it, when it leads with one we are willing to borrow. */
const lendVerb = (query: string): {verb: NameVerb; object: string} | null => {
    const [head, ...rest] = query.split(" ")
    const key = head?.toLowerCase() ?? ""
    if (!isNameVerb(key) || !QUERY_VERBS.has(key)) return null
    const object = rest.join(" ").trim()
    if (!object) return null
    return {verb: key, object}
}

/** How much of a query survives beside a named app: it is keyword salad, worse the longer it runs. */
const QUERY_TAIL_WORDS = 2

/** Words that cannot end a phrase — a fixed cut lands on one often ("activities for"). */
const DANGLING_WORDS = new Set([
    "a",
    "an",
    "and",
    "at",
    "by",
    "for",
    "from",
    "in",
    "of",
    "on",
    "or",
    "the",
    "to",
    "with",
])

/** The query beside a named app: its own name dropped, then trimmed to a short qualifier. */
const qualifierFor = (query: string, appName: string): string => {
    const isAppWord = appWordTest(appName)
    const words = query.split(/\s+/).filter(Boolean)
    let start = 0
    while (start < words.length && isAppWord(words[start].toLowerCase())) start += 1
    const tail = words.slice(start, start + QUERY_TAIL_WORDS)
    while (tail.length && DANGLING_WORDS.has(tail[tail.length - 1].toLowerCase())) tail.pop()
    return tail.join(" ")
}

/** "Search issues" → "Searched GitHub issues" once the app is known; null when there is no known
 * verb. `ours` opts into the platform glossary. */
const conjugate = (
    label: string,
    ours: boolean,
    appName?: string,
    query?: string,
): BuiltActivity | null => {
    const split = splitVerb(label, appName)
    if (!split) return null
    const parts = verbParts(split.verb)
    const forms = parts.verb
    const object = split.rest.join(" ").trim()
    const say = (phrase: string): ToolActivity => withObject(split.verb, phrase)
    // A search says what it looked for, so the query replaces the object entirely.
    if (query) {
        const lent = lendVerb(query)
        const verbId = lent?.verb ?? split.verb
        const asked = lent?.object ?? query
        // Known app becomes the subject; until then the query is all the row has.
        const phrase = appName
            ? [appName, qualifierFor(asked, appName)].filter(Boolean).join(" ")
            : lent || PREPOSITION_VERBS.has(verbId)
              ? asked
              : // German searches "nach" a query but finds or reads "für" it.
                verbId === "search"
                ? tNow("chat.toolActivity.forSearchQuery", {query: asked})
                : tNow("chat.toolActivity.forQuery", {query: asked})
        // A running find searches "nach" the query in German, and a done find has found it "für"
        // the query, so the two tenses take different phrases.
        const activity =
            verbId === "find" && !appName && !lent
                ? {
                      running: withObject(
                          verbId,
                          tNow("chat.toolActivity.forSearchQuery", {query: asked}),
                      ).running,
                      done: withObject(verbId, phrase).done,
                  }
                : withObject(verbId, phrase)
        return {
            activity,
            namedApp: Boolean(appName),
            ...verbParts(verbId),
        }
    }
    if (!object) {
        return appName
            ? {activity: say(appName), namedApp: true, ...parts}
            : {
                  activity: {running: capitalized(forms.running), done: capitalized(forms.done)},
                  namedApp: false,
              }
    }
    // A glossary term brings its own article and never takes an app name: it is ours.
    const term = ours ? platformTerm(object.toLowerCase(), SEARCH_VERBS.has(split.verb)) : undefined
    if (term) return {activity: say(term), namedApp: false, ...parts}
    // An article the action name already carries ("Create an issue") has to come off before the app
    // goes in front of the noun, or it lands mid-phrase ("Created GitHub an issue").
    const words = object.split(" ")
    const carried = ARTICLES.has(words[0]?.toLowerCase() ?? "")
    const noun = (carried ? words.slice(1) : words).join(" ")
    if (!noun) return {activity: say(object), namedApp: false, ...parts}
    const app = appName && !echoesApp(noun, appName) ? appName : undefined
    // The app modifies the noun, so the article is chosen for whichever word now comes first.
    const phrase = app ? `${app} ${noun}` : noun
    const single = carried || (words.length === 1 && !noun.endsWith("s"))
    return {
        activity: say(single ? withArticle(app ?? noun, phrase) : phrase),
        ...(single ? {single: {verb: split.verb, noun: phrase}} : {}),
        namedApp: Boolean(app),
        ...parts,
    }
}

/** The object is an English word from a tool's name in every language. */
const plural = (noun: string): string => {
    if (/[^aeiou]y$/i.test(noun)) return `${noun.slice(0, -1)}ies`
    return /(?:s|x|z|ch|sh)$/i.test(noun) ? `${noun}es` : `${noun}s`
}

/** Our own lookups: "list_sessions", "query_spans". */
const CHECK = /^(?:list|query)_(.+)$/

const eachTense = (
    {running, done}: ToolActivity,
    say: (action: string) => string,
): ToolActivity => ({running: say(running), done: say(done)})

/** The integration slug the catalog keys on ("github"). `parseGatewayToolName` title-cases the
 * same token and loses it. */
const sourceKeyOf = (raw: string): string | undefined => {
    const parts = raw.split("__").filter(Boolean)
    if (parts[0] === "tools" && parts.length >= 4) return parts[2]
    if (parts.length >= 2) return parts[parts.length - 2]
    return undefined
}

/** Codex names its builtins in prose rather than with an identifier. */
const CODEX_READ_TITLE = /^Read file '(.+)'$/
const CODEX_LIST_TITLE = /^List files in '(.+)'$/

/** An identifier-shaped name, as opposed to Codex's prose titles and raw shell commands. */
const isTokenName = (raw: string): boolean => /^[\w.-]+$/.test(raw)

const clamp = (text: string, max: number): string => {
    const normalized = text.trim().replace(/\s+/g, " ")
    if (normalized.length <= max) return normalized
    const points = Array.from(normalized)
    return points.length <= max ? normalized : `${points.slice(0, max).join("")}…`
}

interface ParsedShape {
    label: string
    source?: string
    sourceKey?: string
    kind: ToolKind
    activity?: BuiltActivity
}

/** `WebSearch` and `createIssue` are words run together. */
const spacedName = (name: string): string => name.replace(/([a-z])([A-Z])/g, "$1_$2")

/** `SLACK_SEND_MESSAGE` on the server `slack` says the server twice. */
const withoutServer = (tool: string, server?: string): string =>
    server && tool.toLowerCase().startsWith(`${server.toLowerCase()}_`)
        ? tool.slice(server.length + 1)
        : tool

const parseMcpName = (
    raw: string,
    ours: boolean,
    appName?: string,
    query?: string,
): ParsedShape => {
    const separator = raw.startsWith("mcp__") ? "__" : "."
    const parts = raw.split(separator).filter(Boolean)
    const tool = parts[parts.length - 1]
    const server = parts.length >= 3 ? parts[1] : undefined
    const serverLabel = server ? parseGatewayToolName(server).label : undefined
    const {label} = parseGatewayToolName(spacedName(withoutServer(tool, server)))
    return {
        label,
        source: serverLabel ? `${serverLabel} · MCP` : "MCP",
        // No sourceKey: an MCP server is not a tool-catalog integration, so there is nothing to
        // look up and the row must not pay for a query.
        kind: "mcp",
        activity:
            conjugate(label, ours, ours ? undefined : (appName ?? serverLabel), query) ?? undefined,
    }
}

/**
 * Family and wording from the wire name, or from the arguments where the name is not a name: Codex
 * records a shell call under its command and a read under an English sentence, because `otel.ts`
 * uses the ACP title as the identifier. `wrapped` marks our own MCP server, which opts into the
 * glossary — a bare name is ours too, a gateway or third-party MCP name never is.
 */
const parseShape = (raw: string, input: unknown, ours: boolean, appName?: string): ParsedShape => {
    const query = queryFor(input)
    const token = isTokenName(raw)
    if (token && /^mcp(__|\.)/.test(raw)) return parseMcpName(raw, ours, appName, query)
    if (token && raw.includes("__")) {
        const parsed = parseGatewayToolName(raw)
        return {
            label: parsed.label,
            source: parsed.source,
            sourceKey: parsed.source ? sourceKeyOf(raw) : undefined,
            kind: parsed.source ? "gateway" : "platform",
            activity: conjugate(parsed.label, false, appName ?? parsed.source, query) ?? undefined,
        }
    }
    // Codex titles a shell call with its command. Requiring the title to BE the command's first
    // word keeps a properly named tool that merely takes `command` from reading as a shell.
    const command = isRecord(input) && typeof input.command === "string" ? input.command : ""
    if (command && (!token || command.split(/\s+/)[0] === raw)) {
        return {
            label: tNow("chat.toolActivity.labelCommand"),
            kind: "shell",
            activity: {activity: sentence("runCommand"), namedApp: false, ...verbParts("run")},
        }
    }
    if (CODEX_READ_TITLE.test(raw)) {
        return {
            label: tNow("chat.toolActivity.labelFile"),
            kind: "file",
            activity: {activity: sentence("readFile"), namedApp: false, ...verbParts("read")},
        }
    }
    if (CODEX_LIST_TITLE.test(raw)) {
        return {
            label: tNow("chat.toolActivity.labelFiles"),
            kind: "file",
            activity: {
                activity: sentence("listFiles"),
                namedApp: false,
                ...verbParts("listing"),
            },
        }
    }
    if (!token) return {label: clamp(raw, 60), kind: "platform"}
    // No source to go on: a gateway action slug (`GITHUB_SEARCH_ISSUES`) and a reference tool's
    // workflow slug are the same shape here, so an unknown verb keeps its plain label either way.
    const {label} = parseGatewayToolName(spacedName(raw))
    return {label, kind: "platform", activity: conjugate(label, ours, appName, query) ?? undefined}
}

const basename = (path: string): string => path.split("/").filter(Boolean).pop() ?? path

/** An id-shaped path segment, which names nothing a reader can recognise. */
const ID_SEGMENT = /^[0-9a-f]{8}-[0-9a-f-]{20,}$/i

/** The one entry a listing came back with, when it is a plain short line. */
const singleEntry = (output: unknown): string | undefined => {
    const text = typeof output === "string" ? stripFenceLine(output) : undefined
    return text && !text.includes("\n") && text.length <= 60 ? text : undefined
}

const stripFenceLine = (text: string): string => text.replace(/^```\w*\n?|\n?```$/g, "").trim()

/** What a path is called: a skill by its folder, an attachment by the file its listing found. */
const fileLabel = (path: string, output?: unknown): string => {
    const parts = path.split("/").filter(Boolean)
    const name = parts.pop() ?? path
    const folder = parts.pop()
    if (name === "SKILL.md" && folder) return tNow("chat.toolActivity.skillFile", {name: folder})
    if (folder === "attachments" && ID_SEGMENT.test(name))
        return singleEntry(output) ?? tNow("chat.toolActivity.anAttachment")
    // The mount roots are named by id too: the session's workspace and the agent's own files.
    if (ID_SEGMENT.test(name)) return tNow("chat.toolActivity.theWorkspace")
    if (name.endsWith("-agent") && ID_SEGMENT.test(name.slice(0, -6)))
        return tNow("chat.toolActivity.agentFiles")
    return name
}

/** Arguments naming what the call was looking for. */
const QUERY_KEYS = ["use_cases", "query", "keywords", "search"]

/** What the call was looking for, or "" when it was not a search. */
const queryFor = (input: unknown): string => {
    if (!isRecord(input)) return ""
    for (const key of QUERY_KEYS) {
        const text = queryText(input[key])
        if (text) return clamp(text, 48)
    }
    return ""
}

/** A query argument as one line: a plain string, or a list joined. */
const queryText = (value: unknown): string => {
    if (typeof value === "string") return value
    if (Array.isArray(value)) return value.filter((v) => typeof v === "string").join(", ")
    return ""
}

/** The short technical string beside the sentence: a command, or a filename. */
const toolDetail = (raw: string, input?: unknown, output?: unknown): string | undefined => {
    if (isRecord(input)) {
        const command = input.command
        if (typeof command === "string" && command) return clamp(readableCommand(command), 48)
        for (const key of PATH_KEYS) {
            const value = input[key]
            if (typeof value === "string" && value) return clamp(fileLabel(value, output), 48)
        }
        // A regex is not prose, so it stays in the detail slot where monospace reads right.
        const pattern = input.pattern
        if (typeof pattern === "string" && pattern) return clamp(pattern, 48)
    }
    const read = CODEX_READ_TITLE.exec(raw)
    if (read) return clamp(basename(read[1]), 48)
    const list = CODEX_LIST_TITLE.exec(raw)
    if (list) return clamp(basename(list[1]), 48)
    return undefined
}

/** A registered activity as a `BuiltActivity`; only the app-naming form fills `namedApp`. */
const overrideActivity = (
    override: LookedUpEntry | undefined,
    ownApp?: string,
): BuiltActivity | null => {
    const activity = override?.activity
    if (!activity) return null
    const {verb, frame} = override
    if (typeof activity !== "function") return {activity, namedApp: false, verb, frame}
    const built = activity(ownApp)
    // A function may decline (undefined) and let the reported tool's own wording speak.
    return built ? {activity: built, namedApp: Boolean(ownApp), verb, frame} : null
}

/** How a reported tool reads: read-only verbs unless the call actually ran it. */
const reportedActivity = (action: string, appName: string): BuiltActivity | null => {
    const label = parseGatewayToolName(action).label
    return splitVerb(label, appName) ? conjugate(label, false, appName) : null
}

/** A registration merges ONTO the built-in default field-wise, so a skin that overrides only the
 * summary keeps the default's wording rather than falling back to the parsed name. */
const lookupToolDisplay = (canonical: string): LookedUpEntry | undefined => {
    const key = canonical.toLowerCase()
    // The name is data ("constructor" is a valid tool name), so own keys only.
    const base = Object.hasOwn(DEFAULT_TOOL_DISPLAY, key)
        ? inLanguage(DEFAULT_TOOL_DISPLAY[key])
        : undefined
    const registered = Object.hasOwn(store.toolDisplay, key) ? store.toolDisplay[key] : undefined
    if (!base) return registered
    if (!registered) return base
    // A registered verb brings no frame, so the built-in one must not outlive its verb.
    if (registered.verb) return {...base, ...registered, frame: undefined}
    // A registered sentence without a verb drops the built-in verb and frame too: the frame would
    // put the object in place of the skin's words. A summary-only entry keeps both.
    if (registered.activity) return {...base, ...registered, verb: undefined, frame: undefined}
    return {...base, ...registered}
}

/**
 * Resolve display info for a raw runtime tool name. Pure and total — never throws.
 *
 * `input`/`output` are optional; callers wanting only a label may omit them. `appName` comes from
 * the catalog, which answers late: resolve once without it, look up `sourceKey`, resolve again.
 */
export const resolveToolDisplay = (
    raw: string,
    input?: unknown,
    appName?: string,
    output?: unknown,
    agentName?: string,
): ResolvedToolDisplay => {
    // Canonical for the override lookup, raw for the shape: the same platform tool must get its
    // wording under every harness, while a third-party MCP tool still reads as an MCP tool.
    const canonical = canonicalToolName(raw)
    const override = lookupToolDisplay(canonical)
    // Our own tools carry no useful provenance — dropping the wrapper's chip makes one call read
    // identically under all three harnesses.
    const wrapped = canonical !== raw
    // Wrapped names are ours by construction; a bare name only if we ship it under that name.
    const ours = wrapped || SHIPPED_TOOL_NAMES.has(canonical.toLowerCase())
    // Until the catalog answers, the slug title-cased reads as a gateway name does ("Googlecalendar").
    const bare = !ours && isTokenName(raw) && !raw.includes("__") && !/^mcp(__|\.)/.test(raw)
    const hinted = bare ? hintedApp(canonical) : undefined
    const own: {slug?: string; action?: string} | undefined =
        override?.app?.(input, output) ?? (hinted ? {slug: hinted} : undefined)
    const ownApp = own?.slug ? (appName ?? parseGatewayToolName(own.slug).label) : undefined
    // A bare name that already carries its app shows it as the logo, not spliced into the sentence.
    const parsed = parseShape(raw, input, ours, bare && own ? undefined : appName)
    // A registered label/source overrides the parsed shape piecewise — the skin contract. The
    // built-in defaults never set either; they word a call through `activity` instead.
    const label = override?.label ?? parsed.label
    // Whichever sentence wins answers "is the app already in it?", which decides the chip.
    const described = override?.describe?.(input, output, agentName)
    const agentRef = override?.agentRef?.(input)
    const built =
        (described ? {activity: described, namedApp: false} : null) ??
        overrideActivity(override, ownApp) ??
        (own?.action && ownApp ? reportedActivity(own.action, ownApp) : null) ??
        parsed.activity
    const kind =
        override?.kind ?? (own?.slug && parsed.kind === "platform" ? "gateway" : parsed.kind)
    const icon = override?.icon ?? resolveActivityIcon(kind, canonical)
    // What each call looked for differs, so the count reads the name without its arguments.
    const counted = (count: number): ToolActivity => {
        if (kind === "shell")
            return {
                running: tNow("chat.toolActivity.runCommandsRunning", {count}),
                done: tNow("chat.toolActivity.runCommandsDone", {count}),
            }
        if (icon === "web-fetch")
            return {
                running: tNow("chat.toolActivity.fetchPagesRunning", {count}),
                done: tNow("chat.toolActivity.fetchPagesDone", {count}),
            }
        const one =
            overrideActivity(override, ownApp) ??
            (own?.action && ownApp ? reportedActivity(own.action, ownApp) : null) ??
            parseShape(raw, undefined, ours, bare && own ? undefined : appName).activity
        return one?.single
            ? withObject(one.single.verb, `${count} ${plural(one.single.noun)}`)
            : eachTense(one?.activity ?? {running: label, done: label}, (action) =>
                  tNow("chat.toolActivity.times", {action, count}),
              )
    }
    const looked = ours ? CHECK.exec(canonical.toLowerCase())?.[1].replace(/_/g, " ") : undefined
    const check = looked && (platformTerm(looked, false) ?? looked)
    const description =
        kind === "shell" && isRecord(input) ? stringAt(input.description)?.trim() : undefined
    return {
        raw,
        kind,
        label,
        source:
            override?.source ??
            (wrapped || built?.namedApp ? undefined : (appName ?? parsed.source)),
        sourceKey: own?.slug ?? (wrapped ? undefined : parsed.sourceKey),
        activity: built?.activity ?? {running: label, done: label},
        detail: toolDetail(raw, input, output),
        summary: override?.summary,
        verb: built?.verb,
        frame: built?.frame ?? (built?.verb ? registeredFrame(built.verb) : undefined),
        icon,
        counted,
        ...(own?.action ? {tool: parseGatewayToolName(own.action).label} : {}),
        ...(check ? {check} : {}),
        ...(description ? {description} : {}),
        ...(agentRef ? {agentRef} : {}),
    }
}

/** A call as one sentence; a detail (a command, a file name) takes the object's place. */
export const activityPhrase = (
    {activity, detail, frame}: Pick<ResolvedToolDisplay, "activity" | "detail" | "frame">,
    tense: "running" | "done",
): string => {
    if (!detail) return activity[tense]
    const sentence = frame?.[tense]
    return sentence?.includes("{{object}}")
        ? sentence.replace("{{object}}", detail)
        : `${activity[tense]} ${detail}`
}

/** How many kinds a row of checks names before it counts the rest. */
const NAMED_CHECKS = 3

/** Several checks as one sentence: "Checked sessions, schedules, triggers and 2 more". */
export const checksPhrase = (checks: readonly string[]): ToolActivity => {
    const more = checks.length - NAMED_CHECKS
    const named = checks.slice(0, NAMED_CHECKS)
    const object = formatList(
        more > 0 ? [...named, tNow("chat.toolActivity.moreChecks", {count: more})] : named,
        {type: "conjunction", style: "long"},
    )
    const {running, done} = withObject("list", object)
    return {running: capitalized(running), done: capitalized(done)}
}

/** A call as its row says it. The agent's own description of a command stands in for the command;
 * an approval never reads it. */
export const stepPhrase = (display: ResolvedToolDisplay, tense: "running" | "done"): string =>
    display.description ?? activityPhrase(display, tense)

/** A tool sentence dropped into prose ("…before running a command"): a gerund, so decapitalise.
 * Only a leading verb loses its capital. German keeps it, as its rows can open with a noun ("Datei
 * gelesen"), and so does a language that puts the object first: its row can open with an app's
 * name ("GitHub issuesを検索中"). */
export const inSentence = (phrase: string): string =>
    phrase &&
    getActiveLanguage() !== "de-DE" &&
    tNow("chat.toolActivity.withObjectRunning").startsWith("{{verb}}")
        ? phrase.charAt(0).toLowerCase() + phrase.slice(1)
        : phrase
