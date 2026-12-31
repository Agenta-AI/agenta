import {
    RECENT_TRIGGER_DELIVERIES_LIMIT,
    type TriggerDelivery,
} from "@agenta/entities/gatewayTrigger"
import {createT, formatLocale} from "@agenta/i18n"
import automationsEditorCatalog from "@agenta/i18n/catalogs/automations.editor"
import automationsModelCatalog from "@agenta/i18n/catalogs/automations.model"

import {deliveryOutcome, type Automation} from "./automationModel"

/**
 * What a delivery row means, in the words the run history speaks.
 *
 * Pure, like `automationModel` — the run screen reads a delivery through these and never
 * branches on the raw payload, so the row, the pane header and the empty state can never
 * disagree about what a run was called or whether it produced anything.
 */

const tNow = createT(automationsModelCatalog)
const tEditor = createT(automationsEditorCatalog)

/** The window the run-history caption counts over, and the only one this screen claims. */
export const RUN_WINDOW_DAYS = 30

/** Newest first — the order every surface here reads deliveries in. */
export function sortRuns(deliveries: TriggerDelivery[]): TriggerDelivery[] {
    return [...deliveries].sort((a, b) => (b.created_at ?? "").localeCompare(a.created_at ?? ""))
}

/** How many of these ran inside the caption's window. */
export function countRecentRuns(deliveries: TriggerDelivery[], now = Date.now()): number {
    const cutoff = now - RUN_WINDOW_DAYS * 24 * 60 * 60 * 1000
    return deliveries.filter((delivery) => {
        const at = Date.parse(delivery.created_at ?? "")
        return Number.isFinite(at) && at >= cutoff
    }).length
}

/**
 * "12 runs in 30 days": the caption under the card, the heading and the list row. Counted from
 * the capped recent read, so above the cap it says "100+ runs in 30 days".
 */
export function runCountCaption(count: number): string {
    return count > RECENT_TRIGGER_DELIVERIES_LIMIT
        ? tEditor("automations.editor.runsIn30DaysOver", {limit: RECENT_TRIGGER_DELIVERIES_LIMIT})
        : tEditor("automations.editor.runsIn30Days", {count})
}

/** One run of rows under one heading — a day by default, whatever the view groups by otherwise. */
export interface RunDayGroup {
    /** Stable key ("2026-09-08", "ok", "scheduled"), and the list's React key. */
    key: string
    /** Heading — "Today", "Yesterday", "Fri", "27 Aug". `null` draws none. */
    label: string | null
    runs: TriggerDelivery[]
}

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * UTC midnight — runs group by calendar day, not by rolling 24h buckets.
 *
 * Every run time here is UTC, as the schedule is: "Next run … 09:00 UTC" and the run it starts
 * then read the same "09:00", in whatever zone the reader's browser is in.
 */
function startOfDay(ms: number): number {
    const date = new Date(ms)
    date.setUTCHours(0, 0, 0, 0)
    return date.getTime()
}

function dayKey(ms: number): string {
    return new Date(ms).toISOString().slice(0, 10)
}

/**
 * What day a run happened, in the reader's terms.
 *
 * Title case here; the group heading upper-cases it. Inside the last week the weekday alone is
 * unambiguous, so it says "Fri" rather than a date the reader has to decode back into one.
 */
function dayLabel(ms: number, now: number): string {
    const days = Math.round((startOfDay(now) - startOfDay(ms)) / DAY_MS)
    if (days <= 0) return tNow("automations.model.dayToday")
    if (days === 1) return tNow("automations.model.dayYesterday")
    const date = new Date(ms)
    const locale = formatLocale()
    if (days < 7) return date.toLocaleDateString(locale, {weekday: "short", timeZone: "UTC"})
    // English keeps its day-first form; another language writes the date its own way.
    if (locale)
        return date.toLocaleDateString(locale, {day: "numeric", month: "short", timeZone: "UTC"})
    return `${date.getUTCDate()} ${date.toLocaleDateString(undefined, {month: "short", timeZone: "UTC"})}`
}

/**
 * "08:00" (UTC) — the stamp a row carries.
 *
 * Not a relative age: the day heading above the row has already said which day, so repeating
 * "12d ago" on every row would restate the heading and lose the only fact it was missing.
 * `h23` is pinned because `hour12: false` alone still prints midnight as "24:00" on some ICUs.
 */
export function runTimeOfDay(delivery: TriggerDelivery): string {
    const at = Date.parse(delivery.created_at ?? "")
    if (!Number.isFinite(at)) return ""
    return new Date(at).toLocaleTimeString(formatLocale(), {
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
        timeZone: "UTC",
    })
}

/** "Today 08:00" / "Fri 16:12" — the pane header, in the list's day-and-time vocabulary. */
export function runWhenLabel(delivery: TriggerDelivery, now = Date.now()): string {
    const at = Date.parse(delivery.created_at ?? "")
    if (!Number.isFinite(at)) return ""
    return `${dayLabel(at, now)} ${runTimeOfDay(delivery)}`.trim()
}

/**
 * The runs bucketed by the day they ran on — the list's DEFAULT shape, not an optional filter.
 *
 * Newest group first and newest run inside it, off `sortRuns`, so the order is the one every
 * other surface here reads. A row whose timestamp will not parse cannot claim a day, so it
 * falls into a trailing "Earlier" group rather than being dropped or dated wrongly.
 */
export function runDayGroups(deliveries: TriggerDelivery[], now = Date.now()): RunDayGroup[] {
    const groups: RunDayGroup[] = []
    for (const delivery of sortRuns(deliveries)) {
        const at = Date.parse(delivery.created_at ?? "")
        const dated = Number.isFinite(at)
        const key = dated ? dayKey(at) : "unknown"
        const last = groups[groups.length - 1]
        if (last?.key === key) {
            last.runs.push(delivery)
            continue
        }
        groups.push({
            key,
            label: dated ? dayLabel(at, now) : tNow("automations.model.dayEarlier"),
            runs: [delivery],
        })
    }
    return groups
}

/**
 * What to call one run.
 *
 * A capture-only test delivery says so first: it never invoked, so calling it by its event
 * would promise a conversation that does not exist. Otherwise a schedule run is simply
 * scheduled — its cron is the automation's, not this row's — and an event run is named by the
 * event that arrived.
 */
export function runLabel(delivery: TriggerDelivery): string {
    if (delivery.data?.is_test) return tNow("automations.model.runTest")
    if (delivery.schedule_id) return tNow("automations.model.runScheduled")
    const event = readableEventKey(delivery.data?.event_key ?? "")
    return event || tNow("automations.model.runDefault")
}

/** "GITHUB_STAR_ADDED_EVENT" → "Github star added". The trailing "EVENT" adds nothing. */
export function readableEventKey(eventKey: string): string {
    const words = eventKey
        .trim()
        .split(/[_\s./-]+/)
        .filter(Boolean)
        .map((part) => part.toLowerCase())
    if (words.length > 1 && words[words.length - 1] === "event") words.pop()
    if (!words.length) return ""
    const sentence = words.join(" ")
    return sentence.charAt(0).toUpperCase() + sentence.slice(1)
}

/** The start request may have left and its answer was lost, so the agent may have run. */
export const isUnconfirmed = (delivery: TriggerDelivery): boolean =>
    String(delivery.status?.code ?? "") === "504"

export const skippedNeedsSetupLabel = (): string => tNow("automations.model.skippedNeedsSetup")

/** Dot colour, from `deliveryOutcome` — never `status.type`, which the backend never sets. */
export function runDotClass(delivery: TriggerDelivery): string {
    switch (deliveryOutcome(delivery)) {
        case "ok":
            return "bg-success"
        case "bad":
            return "bg-destructive"
        case "skipped":
        case "retrying":
            return "bg-warning"
        default:
            return "bg-muted-foreground/50"
    }
}

/** Spoken form of the same thing, for the readers a colour does not reach. */
export function runOutcomeLabel(delivery: TriggerDelivery): string {
    switch (deliveryOutcome(delivery)) {
        case "ok":
            return tNow("automations.model.outcomeSucceeded")
        case "bad":
            return isUnconfirmed(delivery)
                ? tNow("automations.model.outcomeUnconfirmed")
                : tNow("automations.model.outcomeFailed")
        // The dispatcher skips a fire only when the agent's model needs setup.
        case "skipped":
            return skippedNeedsSetupLabel()
        case "retrying":
            return tNow("automations.model.outcomeRetrying")
        default:
            // "Running", not "Pending": a delivery that is neither succeeded nor failed has
            // been handed to the runner, which has it in flight rather than queued.
            return tNow("automations.model.outcomeRunning")
    }
}

/**
 * How long a run took.
 *
 * DERIVED, not reported: a delivery carries no duration field, so this is the distance between
 * the row being written (`created_at`) and the time of its status, which the API sets to when
 * the run ended. A run that has not ended has no length yet. A zero distance would be a
 * measurement rather than the absence of one, so that case returns null too and the caller drops
 * the clause.
 */
export function runDuration(delivery: TriggerDelivery): string | null {
    const outcome = deliveryOutcome(delivery)
    if (outcome !== "ok" && outcome !== "bad") return null
    const started = Date.parse(delivery.created_at ?? "")
    const ended = Date.parse(delivery.status?.timestamp ?? "")
    if (!Number.isFinite(started) || !Number.isFinite(ended)) return null
    const ms = ended - started
    if (ms <= 0) return null

    const seconds = Math.round(ms / 1000)
    if (seconds < 1) return null
    if (seconds < 60) return `${seconds}s`
    const minutes = Math.floor(seconds / 60)
    if (minutes < 60) {
        const rest = seconds % 60
        return rest ? `${minutes}m ${rest}s` : `${minutes}m`
    }
    const hours = Math.floor(minutes / 60)
    const rest = minutes % 60
    return rest ? `${hours}h ${rest}m` : `${hours}h`
}

/**
 * Whether this run has a conversation to show.
 *
 * Four ways it does not, and all four are ordinary: a capture-only test delivery never
 * invokes; a run that waits for its next try has not started; a delivery that failed before invoking (the dispatcher writes `400` on the rejected
 * request) never got as far as a session; and a row written before the dispatcher stamped
 * `session_id` has nothing to point at. Mounting the conversation on any of them would open a
 * transcript that can only ever spin.
 */
export function runSessionId(delivery: TriggerDelivery): string | null {
    if (delivery.data?.is_test) return null
    if (deliveryOutcome(delivery) === "retrying") return null
    if (String(delivery.status?.code ?? "") === "400") return null
    return delivery.data?.session_id || null
}

/** Why a run has no conversation, when the delivery says. */
export function runError(delivery: TriggerDelivery): string | null {
    return delivery.data?.error || delivery.status?.stacktrace || null
}

/**
 * Why a failed run failed, in a sentence a reader can act on.
 *
 * The dispatcher's `status.message` is only ever "failed", so it is never shown; the code says
 * which stage gave up. The error detail, when there is one, follows for the reader who wants it —
 * except for a revoked connection and a lost start, where the advice is the whole message.
 */
export function runFailureReason(delivery: TriggerDelivery): string {
    const code = String(delivery.status?.code ?? "")
    const detail = runError(delivery)?.trim()
    if (code === "409") {
        return tNow("automations.model.failureConnection")
    }
    if (isUnconfirmed(delivery)) {
        return tNow("automations.model.failureUnconfirmed")
    }
    const lead =
        code === "400"
            ? tNow("automations.model.failurePrepare")
            : code === "500"
              ? tNow("automations.model.failureStart")
              : tNow("automations.model.failureStopped")
    return detail ? tNow("automations.model.failureWithDetail", {lead, detail}) : lead
}

/** The owner filter `useTriggerDeliveries` takes, in this app's vocabulary. */
export function deliveriesOwner(automation: Automation | null) {
    if (!automation?.id) return undefined
    return {
        kind: automation.kind === "schedule" ? ("schedule" as const) : ("subscription" as const),
        id: automation.id,
    }
}
