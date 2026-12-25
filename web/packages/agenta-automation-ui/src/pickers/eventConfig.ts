import {useTriggerConnectionsQuery, useTriggerEvent} from "@agenta/entities/gatewayTrigger"

import type {Automation} from "../automationModel"

import {eventLabel} from "./connectedApps"

export type EventConfig = Record<string, unknown>

/** The event's required filters that are still blank. */
export function requiredGaps(schema: EventConfig | null, values: EventConfig): string[] {
    const declared = schema?.required
    if (!Array.isArray(declared)) return []
    return declared
        .filter((key): key is string => typeof key === "string")
        .filter((key) => {
            const value = values[key]
            if (value === undefined || value === null || value === "") return true
            return Array.isArray(value) && value.length === 0
        })
}

/**
 * The event's filter schema without its deprecated fields: a deprecated field with a default read
 * as a required setting. Null when nothing is left to fill.
 */
export function liveConfigSchema(config: unknown): EventConfig | null {
    if (!config || typeof config !== "object") return null
    const schema = config as EventConfig
    const properties = schema.properties as EventConfig | undefined
    if (!properties) return schema
    const kept = Object.fromEntries(
        Object.entries(properties).filter(
            ([, property]) => !(property as {deprecated?: unknown} | null)?.deprecated,
        ),
    )
    if (Object.keys(kept).length === 0) return null
    const required = Array.isArray(schema.required)
        ? schema.required.filter((key) => typeof key === "string" && key in kept)
        : schema.required
    return {...schema, properties: kept, required}
}

/** The catalog's entry of the event an automation runs on; inert for a schedule. */
export const useBoundEvent = ({
    kind,
    connectionId,
    eventKey,
}: Pick<Automation, "kind" | "connectionId" | "eventKey">) => {
    const {connections} = useTriggerConnectionsQuery()
    const isEvent = kind === "event"
    const integrationKey = isEvent
        ? (connections.find(({id}) => id === connectionId)?.integration_key ?? "")
        : ""
    const {event} = useTriggerEvent(integrationKey, isEvent ? (eventKey ?? "") : "")
    return isEvent && eventKey && event ? event : null
}

/** The bound event's name without the trailing "trigger"; "" until it loads. */
export const boundEventName = (event: ReturnType<typeof useBoundEvent>): string =>
    event ? eventLabel(event.name, event.key) : ""

/** Whether an event from the catalog still needs filters. A default fills its field by itself. */
export const lacksFilters = (
    event: ReturnType<typeof useBoundEvent>,
    config: EventConfig | undefined,
): boolean => {
    const schema = liveConfigSchema(event?.trigger_config)
    const properties = (schema?.properties ?? {}) as Record<string, {default?: unknown} | null>
    const defaults = Object.fromEntries(
        Object.entries(properties).map(([key, property]) => [key, property?.default]),
    )
    return requiredGaps(schema, {...defaults, ...config}).length > 0
}
