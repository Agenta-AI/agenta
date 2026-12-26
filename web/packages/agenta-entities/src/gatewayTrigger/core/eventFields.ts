/**
 * Field tags for an event automation's instruction, built from the catalog payload schema.
 *
 * Each tag is one event field the user can drop into the instruction as a pill. The pill is
 * stored as a selector into the dispatcher's event context: `$.event.attributes.<key>`.
 */
import {selectorPath} from "./selectorPreview"

const EVENT_ATTRIBUTES = "$.event.attributes"
const WRAPPERS = new Set(["data", "payload"])

export interface EventField {
    key: string
    selector: string
    label: string
    /** The provider's own description, or null when the schema has none. */
    description: string | null
}

const words = (path: string[]) =>
    path
        .map((segment) => segment.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/_+/g, " "))
        .join(" ")
        .trim()
        .toLowerCase()

/** `["data", "createdBy"]` → "created by": the object that only wraps the event is left out. */
export function fieldLabel(path: string[]): string {
    return words(path.length > 1 && WRAPPERS.has(path[0]) ? path.slice(1) : path)
}

// Dot form only for a name the backend's JSONPath parser reads: a digit cannot come first.
function selectorStep(key: string): string {
    return /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) ? `.${key}` : `[${JSON.stringify(key)}]`
}

/** The selector for an event field path, in bracket form where a key needs it. */
export function eventFieldSelector(path: string[]): string {
    return EVENT_ATTRIBUTES + path.map(selectorStep).join("")
}

/** A pill's label: the field path made readable, the same label its tag shows. */
export function selectorLabel(selector: string): string {
    const path = selectorPath(selector)
    const prefix = ["event", "attributes"]
    if (!path) return selector
    const field = prefix.every((key, i) => path[i] === key) ? path.slice(2) : path
    return field.length ? fieldLabel(field) : selector
}

function propertiesOf(schema: unknown): [string, Record<string, unknown>][] {
    if (!schema || typeof schema !== "object") return []
    const properties = (schema as {properties?: unknown}).properties
    if (!properties || typeof properties !== "object" || Array.isArray(properties)) return []
    return Object.entries(properties as Record<string, unknown>).map(([key, value]) => [
        key,
        value && typeof value === "object" ? (value as Record<string, unknown>) : {},
    ])
}

function field(path: string[], property: Record<string, unknown>): EventField {
    const description =
        typeof property.description === "string" && property.description.trim()
            ? property.description.trim()
            : null
    return {
        key: path.join("."),
        selector: eventFieldSelector(path),
        label: fieldLabel(path),
        description,
    }
}

/**
 * One field per property of `payload.properties`, in schema order. An object with its own
 * `properties` gives one field per child, labelled with the object's name first; deeper
 * objects and arrays are one field. Two fields with the same label both show their whole path.
 */
export function eventFieldsFromSchema(payloadSchema: unknown): EventField[] {
    const fields = propertiesOf(payloadSchema).flatMap(([key, property]) => {
        const children = property.type === "object" ? propertiesOf(property) : []
        if (!children.length) return [field([key], property)]
        return children.map(([child, value]) => field([key, child], value))
    })
    const labels = fields.map(({label}) => label)
    return fields.map((each) =>
        labels.indexOf(each.label) === labels.lastIndexOf(each.label)
            ? each
            : {...each, label: words(each.key.split("."))},
    )
}
