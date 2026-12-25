import {
    describeSchedule,
    isEntityActive,
    triggerBoundAgentId,
    type TriggerDelivery,
    type TriggerSchedule,
    type TriggerSubscription,
    type ScheduleText,
} from "@agenta/entities/gatewayTrigger"
import {englishScheduleText, scheduleTextNow} from "@agenta/entity-ui/gatewayTrigger"
import {createEnglishT, createT, useT} from "@agenta/i18n"
import automationsModelCatalog from "@agenta/i18n/catalogs/automations.model"

/**
 * The one adapter between the two trigger entities and the single thing this app calls an
 * automation.
 *
 * A cron schedule and an event subscription are different rows on different endpoints, but a
 * reader sees one list of things that run an agent. Every screen here reads {@link Automation}
 * instead of branching on which entity it came from; `raw` keeps the source row for the edit
 * and start/stop calls, which stay per-kind.
 *
 * Pure by design — no React, no hooks — so the mapping is testable and the hooks stay thin.
 */

const tNow = createT(automationsModelCatalog)
/** For the generated name, which is saved to the API and so stays English. */
const tEnglish = createEnglishT(automationsModelCatalog)
type AutomationsModelT = typeof tNow

/**
 * Subscribes a component to the language, so the label functions below re-render with it. They
 * read the language when called and do not re-render on their own.
 */
export const useAutomationText = () => useT(automationsModelCatalog)

export type AutomationKind = "schedule" | "event"

export type AutomationStatus = "working" | "paused" | "attention"

export interface Automation {
    id: string
    kind: AutomationKind
    name: string
    description: string
    /** The agent it runs, or null when the trigger is unbound. */
    agentId: string | null
    isActive: boolean
    /** Schedules only — the 5-field UTC cron expression. */
    cron: string | null
    /** Event subscriptions only — the provider event key ("GITHUB_STAR_ADDED_EVENT"). */
    eventKey: string | null
    /** Event subscriptions only — the connection the event arrives on. */
    connectionId: string | null
    updatedAt: string | null
    raw: TriggerSchedule | TriggerSubscription
}

export const automationStatusLabel = (status: AutomationStatus): string => {
    switch (status) {
        case "working":
            return tNow("automations.model.statusWorking")
        case "paused":
            return tNow("automations.model.statusPaused")
        default:
            return tNow("automations.model.statusAttention")
    }
}

export function toAutomation(
    entity: TriggerSchedule | TriggerSubscription,
    kind: AutomationKind,
): Automation {
    // The two rows share every header field; only `data` and `connection_id` differ, so each
    // kind is read through its own narrowed view rather than a union field-by-field.
    const schedule = kind === "schedule" ? (entity as TriggerSchedule) : null
    const subscription = kind === "event" ? (entity as TriggerSubscription) : null

    return {
        id: entity.id ?? "",
        kind,
        // An unnamed trigger reads as its slug before it reads as nothing; neither ever falls
        // through to the raw id.
        name: entity.name || entity.slug || UNTITLED_AUTOMATION,
        description: entity.description ?? "",
        agentId: triggerBoundAgentId(entity.data?.references),
        isActive: isEntityActive(entity),
        cron: schedule?.data?.schedule ?? null,
        eventKey: subscription?.data?.event_key ?? null,
        connectionId: subscription?.connection_id ?? null,
        updatedAt: entity.updated_at ?? entity.created_at ?? null,
        raw: entity,
    }
}

/**
 * The id a binding needs looked up before it can name an agent.
 *
 * A trigger written through the SDK or the API often binds only a variant or a revision —
 * the backend stores references as sent and never fills the artifact in. `agentId` then holds
 * that leaf id, which no agent roster is keyed by, and the row reads "Unknown agent" for a
 * perfectly good agent. Null when the artifact is named, or when nothing is.
 */
export function agentBindingLookup(
    references?: Record<string, {id?: string | null} | undefined> | null,
): {kind: "variant" | "revision"; id: string} | null {
    if (references?.application?.id || references?.workflow?.id) return null
    const variantId = references?.application_variant?.id ?? references?.workflow_variant?.id
    if (variantId) return {kind: "variant", id: variantId}
    const revisionId = references?.application_revision?.id ?? references?.workflow_revision?.id
    if (revisionId) return {kind: "revision", id: revisionId}
    return null
}

/**
 * The stored `data.inputs_fields` as an object.
 *
 * The schema allows a bare selector STRING there ("$" = the whole event context), which no editor
 * on this surface can represent — reading one as an object would silently replace it, so it reads
 * as empty and the composer's own warning is what stands between it and an overwrite.
 */
export function automationInputsFields(automation: Automation): Record<string, unknown> {
    const stored = automation.raw.data?.inputs_fields
    return stored && typeof stored === "object" && !Array.isArray(stored)
        ? (stored as Record<string, unknown>)
        : {}
}

/**
 * What the row's status pill says.
 *
 * Stopped is a choice, so it never reads as a problem. Only an automation that is supposed to be
 * running and just failed earns attention — the caller decides what "recent" means, because the
 * delivery window it looks at belongs to the screen, not to the trigger.
 */
export function automationStatus(a: Automation, hasRecentFailure: boolean): AutomationStatus {
    if (!a.isActive) return "paused"
    return hasRecentFailure ? "attention" : "working"
}

/**
 * "Weekdays at 09:00 UTC", or "When star added in Github" — never a cron expression.
 *
 * Schedules go through `describeSchedule`, as the automation rows do, so a row and the automation
 * it opens never describe the same cron two different ways.
 */
export function runsWhenLabel(
    a: Automation,
    text: ScheduleText = scheduleTextNow(),
    tr: AutomationsModelT = tNow,
): string {
    if (a.kind !== "schedule") return eventPhrase(a.eventKey ?? "", tr)

    return describeSchedule(a.cron ?? "", text)
}

/**
 * The name an unnamed automation gets: "Mon at 09:00 UTC — Teach me".
 *
 * The two facts a reader needs to tell one row from another are when it runs and which agent it
 * runs, and both are already chosen by the time this is asked for — so a name can be built rather
 * than demanded. Without an agent there is nothing to build from and the generic name stands.
 */
export function generatedAutomationName(a: Automation, agentName: string | null): string {
    // An event automation with no event yet has nothing to be named after.
    if (a.kind === "event" && !a.eventKey) return UNTITLED_AUTOMATION
    // Saved to the API, so the schedule words stay English (see RULES: never translate saved text).
    const runsWhen = runsWhenLabel(a, englishScheduleText(), tEnglish).trim()
    const agent = (agentName ?? "").trim()
    if (!agent || !runsWhen) return UNTITLED_AUTOMATION
    return `${runsWhen} — ${agent}`
}

/** The English name an unnamed automation falls back to; the screen shows its own translation. */
export const UNTITLED_AUTOMATION = "Untitled automation"

/** {@link generatedAutomationName} as the screen shows it: in the active language. */
export function generatedAutomationLabel(
    a: Automation,
    agentName: string | null,
    untitled: string,
): string {
    if (a.kind === "event" && !a.eventKey) return untitled
    const runsWhen = runsWhenLabel(a).trim()
    const agent = (agentName ?? "").trim()
    if (!agent || !runsWhen) return untitled
    return `${runsWhen} — ${agent}`
}

/**
 * Whether a delivery worked.
 *
 * Reads `status.message`, which is where the backend writes "success" / "failed" / "dispatched".
 * `status.type` is never set, so the shared `deliveryStatusColor` in `@agenta/entity-ui` returns
 * neutral for every row — do not reach for it here.
 */
export function deliveryOutcome(delivery: TriggerDelivery): "ok" | "bad" | "pending" | "skipped" {
    switch ((delivery.status?.message ?? "").toLowerCase()) {
        case "success":
            return "ok"
        case "failed":
            return "bad"
        // Not run because the agent's model needs setup: neither a success nor a failure.
        case "skipped":
            return "skipped"
        default:
            return "pending"
    }
}

/**
 * What to call the agent this automation runs.
 *
 * A binding whose id is not in the agent roster is still a binding — the agent may be archived, or
 * live outside this roster. Calling that "no agent" would both misreport the automation and invite
 * a rebind that quietly replaces something real, so unresolved and unbound stay distinct.
 */
export function agentLabel(
    agentId: string | null,
    resolvedName: string | null,
    rosterReady = true,
): string | null {
    if (resolvedName) return resolvedName
    // A roster that has not answered yet cannot say a binding is unresolvable — calling it
    // unknown mid-load makes a perfectly good agent flash as broken before its name arrives.
    if (!rosterReady) return null
    return agentId ? tNow("automations.model.unknownAgent") : null
}

/** "GITHUB_STAR_ADDED_EVENT" → the app and the event's own words; "EVENT" at the end adds nothing. */
function eventWords(eventKey: string | null): {app: string; words: string} | null {
    const parts = (eventKey ?? "")
        .trim()
        .split(/[_\s./-]+/)
        .filter(Boolean)
        .map((part) => part.toLowerCase())
    if (parts.length > 1 && parts[parts.length - 1] === "event") parts.pop()
    const [app, ...rest] = parts
    return app ? {app, words: rest.join(" ")} : null
}

/** "GITHUB_STAR_ADDED_EVENT" → "Star added", for a row whose Mark is the app's logo. */
export function eventName(eventKey: string | null): string {
    const event = eventWords(eventKey)
    return event ? capitalize(event.words || event.app) : ""
}

/** "GITHUB_STAR_ADDED_EVENT" → "When star added in Github". */
function eventPhrase(eventKey: string, tr: AutomationsModelT): string {
    const event = eventWords(eventKey)
    if (!event) return tr("automations.model.eventWhenNone")
    const app = capitalize(event.app)
    if (!event.words) return tr("automations.model.eventWhenApp", {app})
    return tr("automations.model.eventWhenIn", {event: event.words, app})
}

function capitalize(word: string): string {
    return word.charAt(0).toUpperCase() + word.slice(1)
}
