import {
    getScheduleMessagePreview,
    queryTriggerDeliveries,
    type TriggerDelivery,
} from "@agenta/entities/gatewayTrigger"
import {formatLocale} from "@agenta/i18n"

/** A real event that an app trigger got, to run the agent with. */
export interface SampledEvent {
    id: string
    /** What it is about ("Printer offline on floor 3"), else the event's name. */
    label: string
    /** "2m". */
    time: string
    payload: Record<string, unknown>
}

const RECENT = 4

const payloadOf = (delivery: TriggerDelivery): Record<string, unknown> =>
    (delivery.data?.inputs ?? delivery.data ?? {}) as Record<string, unknown>

const hasPayload = (delivery: TriggerDelivery) => Object.keys(payloadOf(delivery)).length > 0

/** A delivery may have no id; its event always has one. */
const keyOf = (delivery: TriggerDelivery) => delivery.id ?? delivery.event_id

const timeOf = (delivery: TriggerDelivery): number => Date.parse(delivery.created_at ?? "") || 0

/** The fields that name what an event is about, best first. */
const SUBJECT_KEYS = ["subject", "title", "name", "summary", "text", "message", "content"]

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value)

/** The event's own subject: at its top, else in one of its objects ("data", "issue"). */
const subjectOf = ({data}: TriggerDelivery): string => {
    const attributes = data?.event?.attributes
    if (!isRecord(attributes)) return ""
    for (const source of [attributes, ...Object.values(attributes).filter(isRecord)])
        for (const key of SUBJECT_KEYS) {
            const value = source[key]
            if (typeof value === "string" && value.trim()) return value.trim()
        }
    return ""
}

const MINUTE = 60_000

/** "2m", "3h", "5d". */
const shortAge = (at: number): string => {
    const minutes = Math.max(1, Math.round((Date.now() - at) / MINUTE))
    const [value, unit] =
        minutes < 60
            ? [minutes, "minute"]
            : minutes < 1440
              ? [Math.round(minutes / 60), "hour"]
              : [Math.round(minutes / 1440), "day"]
    return new Intl.NumberFormat(formatLocale() ?? "en-US", {
        style: "unit",
        unit,
        unitDisplay: "narrow",
    }).format(value)
}

const toSample = (delivery: TriggerDelivery, label: string): SampledEvent => {
    const at = timeOf(delivery)
    return {
        id: keyOf(delivery),
        label:
            subjectOf(delivery) || getScheduleMessagePreview(delivery.data?.inputs).trim() || label,
        time: at ? shortAge(at) : "",
        payload: payloadOf(delivery),
    }
}

/** The endpoint does not promise an order: the newest few with a payload. */
const newest = (deliveries: TriggerDelivery[], label: string): SampledEvent[] =>
    deliveries
        .filter(hasPayload)
        .sort((a, b) => timeOf(b) - timeOf(a))
        .slice(0, RECENT)
        .map((delivery) => toSample(delivery, label))

const deliveriesOf = async (subscriptionId: string) =>
    (await queryTriggerDeliveries({subscription_id: subscriptionId})).deliveries

export const loadRecentEvents = async (
    subscriptionId: string,
    label: string,
): Promise<SampledEvent[]> => newest(await deliveriesOf(subscriptionId), label)

/** Waits for a new delivery of the subscription. Null when none came or `signal` stopped it. */
export const waitForEvent = async (
    subscriptionId: string,
    label: string,
    signal: AbortSignal,
    {timeoutMs = 120_000, intervalMs = 2000}: {timeoutMs?: number; intervalMs?: number} = {},
): Promise<SampledEvent | null> => {
    const seen = new Set((await deliveriesOf(subscriptionId)).map(keyOf))
    const deadline = Date.now() + timeoutMs
    while (!signal.aborted && Date.now() < deadline) {
        const fresh = (await deliveriesOf(subscriptionId)).find(
            (delivery) => hasPayload(delivery) && !seen.has(keyOf(delivery)),
        )
        if (fresh) return signal.aborted ? null : toSample(fresh, label)
        await new Promise((resolve) => setTimeout(resolve, intervalMs))
    }
    return null
}
