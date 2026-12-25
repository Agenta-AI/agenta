import {
    getScheduleMessagePreview,
    queryTriggerDeliveries,
    type TriggerDelivery,
} from "@agenta/entities/gatewayTrigger"
import {timeAgo} from "@agenta/shared/utils"

/** A real event that an app trigger got, to run the agent with. */
export interface SampledEvent {
    id: string
    /** Its message, else the event's name. */
    label: string
    /** "2m ago". */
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

const toSample = (delivery: TriggerDelivery, label: string): SampledEvent => {
    const at = timeOf(delivery)
    return {
        id: keyOf(delivery),
        // Only the message: the rest of the delivery starts with the event's key.
        label: getScheduleMessagePreview(delivery.data?.inputs).trim() || label,
        time: at ? timeAgo(at) : "",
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
