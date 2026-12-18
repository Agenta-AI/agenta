import {detectValueShape, formatShapeNumber} from "@agenta/shared/utils"

import {withoutAgentRoot} from "../assets/shellCommand"
import {stripFence} from "../assets/toolFormat"

/** What an open step draws for a value: its shape, without the parts only a machine reads. Reads
 * one level; a nested value is read when the reader opens it. */
export type StepValue =
    | {kind: "none"}
    | {kind: "text"; text: string}
    | {kind: "long"; text: string; markdown: boolean}
    | {kind: "link"; url: string}
    | {kind: "flag"; on: boolean}
    | {kind: "date"; at: Date; hasTime: boolean}
    | {kind: "words"; words: readonly string[]}
    | {kind: "items"; items: readonly unknown[]}
    | {
          kind: "record"
          name: string | null
          fields: readonly StepField[]
          /** The fields without the one its name comes from. */
          rest: readonly StepField[]
      }

export interface StepField {
    key: string
    /** The key in plain words: "due_on" is "Due on". */
    label: string
    value: unknown
}

type Fields = Record<string, unknown>

const isFields = (value: unknown): value is Fields =>
    typeof value === "object" && value !== null && !Array.isArray(value)

const isScalar = (value: unknown): value is string | number | boolean =>
    typeof value === "string" || typeof value === "number" || typeof value === "boolean"

const isEmpty = (value: unknown): boolean =>
    value === null ||
    value === undefined ||
    (typeof value === "string" && !value.trim()) ||
    (Array.isArray(value) && !value.length) ||
    (isFields(value) && !Object.keys(value).length)

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i

/** A path made of an ID ("child-sessions/<uuid>/turn-0.md"). A web address still opens a page. */
const ID_PATH = /^(?!https?:)\S*[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\S*$/i

const snakeCase = (key: string): string =>
    key
        .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
        .replace(/[\s-]+/g, "_")
        .toLowerCase()

/** An ID, who and when a record was made or changed, or where its next page starts. */
const RECORD_KEY =
    /^(?:created|updated|deleted)(?:_|$)|(?:^|_)(?:id|ids|uuid|cursor)$|^has_more|^is_\w*truncated$/

const isRecordNoise = (key: string, value: unknown): boolean =>
    RECORD_KEY.test(snakeCase(key)) || (typeof value === "string" && ID_PATH.test(value))

const ACRONYMS = new Set(["api", "csv", "html", "json", "mcp", "pdf", "sdk", "sql", "url"])

/** A field name or a status in plain words. */
export const plainWords = (key: string): string => {
    const words = snakeCase(key).split("_").filter(Boolean)
    const text = words.map((word) => (ACRONYMS.has(word) ? word.toUpperCase() : word)).join(" ")
    return text.charAt(0).toUpperCase() + text.slice(1)
}

const fieldsOf = (record: Fields): StepField[] => {
    const filled = Object.entries(record).filter(([, value]) => !isEmpty(value))
    const read = filled.filter(([key, value]) => !isRecordNoise(key, value))
    // A record of only IDs shows them: an open step is never blank.
    return (read.length ? read : filled).map(([key, value]) => ({
        key,
        label: plainWords(key),
        value,
    }))
}

const NAME_KEYS = [
    "name",
    "title",
    "display_name",
    "displayName",
    "label",
    "login",
    "username",
    "filename",
    "path",
    "slug",
] as const

const nameKeyOf = (record: Fields) =>
    NAME_KEYS.find((key) => typeof record[key] === "string" && record[key].trim())

const nameOf = (record: Fields): string | null => {
    const key = nameKeyOf(record)
    return key ? String(record[key]) : null
}

/** A record with nothing to tell but its name. */
const onlyName = (value: unknown): string | null => {
    if (!isFields(value)) return null
    const name = nameOf(value)
    return name !== null && fieldsOf(value).every(({key}) => key === nameKeyOf(value)) ? name : null
}

const DATE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/

const dateOf = (text: string): StepValue | null => {
    if (!DATE.test(text)) return null
    const iso = text.replace(" ", "T")
    // The server writes UTC, also where it leaves the zone out.
    const at = new Date(iso.length > 10 && !/(?:Z|[+-]\d{2}:?\d{2})$/.test(iso) ? `${iso}Z` : iso)
    if (Number.isNaN(at.getTime())) return null
    return {kind: "date", at, hasTime: at.getTime() % 86_400_000 !== 0}
}

/** Agenta's session tools answer in marked text: a heading for the model, then `key: value` lines
 * and `<tag>` blocks. The text is the tool's, so it is read by scans, not by patterns that can
 * backtrack. */
const markedBody = (text: string): string | null => {
    const end = text.indexOf("\n")
    if (end < 0) return null
    const heading = text.slice(0, end)
    const marked =
        heading.startsWith("[") && heading.endsWith("]") && heading.includes("not instructions.")
    return marked ? text.slice(end + 1) : null
}

const TAG_NAME = /^[a-z_]+$/

/** Each `<tag>\n…\n</tag>` block, and the text left once they are taken out. */
const takeBlocks = (text: string): {rest: string; blocks: [string, string][]} => {
    const blocks: [string, string][] = []
    // A close tag missing after one point is missing after every later one: each is looked for
    // once, so the scan stays linear.
    const unclosed = new Set<string>()
    let rest = ""
    let at = 0
    // The next ">\n", kept while the scan is still before it.
    let close = -1
    while (at < text.length) {
        const open = text.indexOf("<", at)
        if (open < 0) break
        if (close < open) close = text.indexOf(">\n", open)
        if (close < 0) break
        const tag = text.slice(open + 1, close)
        const end =
            TAG_NAME.test(tag) && !unclosed.has(tag) ? text.indexOf(`</${tag}>`, close + 2) : -1
        if (end < 0) {
            if (TAG_NAME.test(tag)) unclosed.add(tag)
            rest += text.slice(at, open + 1)
            at = open + 1
            continue
        }
        const body = text.slice(close + 2, end)
        blocks.push([tag, body.endsWith("\n") ? body.slice(0, -1) : body])
        rest += text.slice(at, open)
        at = end + tag.length + 3
    }
    return {rest: rest + text.slice(at), blocks}
}

const jsonOf = (text: string): unknown => {
    try {
        return JSON.parse(text)
    } catch {
        return undefined
    }
}

const markedFields = (text: string): Fields | null => {
    const marked = markedBody(text)
    if (marked === null) return null
    const fields: Fields = {}
    const {rest: lines, blocks} = takeBlocks(marked)
    for (const [tag, body] of blocks) {
        const rows = body.split("\n").filter((line) => line.trim())
        const items = rows.map(jsonOf)
        fields[tag] = items.every(isFields) ? (items.length === 1 ? items[0] : items) : body
    }
    const head: Fields = {}
    for (const line of lines.split("\n")) {
        const [, key, value] = /^([a-z_]+): (.*)$/.exec(line) ?? []
        // "3 (<uuid>)" is revision 3.
        const plain = value?.replace(/ \([0-9a-f-]{36}\)$/, "")
        if (key) head[key] = jsonOf(plain) ?? plain
    }
    return {...head, ...fields}
}

/** The text parts an MCP server answers with. */
const partsText = (value: readonly unknown[]): string | null => {
    const texts = value.map((part) =>
        isFields(part) && part.type === "text" && typeof part.text === "string" ? part.text : null,
    )
    return texts.length && texts.every((text) => text !== null) ? texts.join("\n\n") : null
}

/** What was really returned: JSON and marked text as data, text without its fence. */
export const parseStepOutput = (value: unknown): unknown => {
    if (Array.isArray(value)) {
        const text = partsText(value)
        return text === null ? value : parseStepOutput(text)
    }
    if (typeof value !== "string") return value
    const text = stripFence(value)
    const data = /^\s*[[{]/.test(text) ? jsonOf(text) : undefined
    if (data !== undefined && typeof data === "object") return data
    return markedFields(text) ?? text
}

/** What a list says about itself, next to its items. */
const PAGING =
    /^(?:count|total|total_count|total_results|cursor|next|next_cursor|has_more|page|limit|offset|ok|success|successful|is_\w*truncated)$/

/** The wrappers around one value taken off: `{count, connections: […]}` is the connections. */
const unwrapped = (value: unknown): unknown => {
    if (!isFields(value)) return value
    const rest = Object.entries(value).filter(
        ([key, inner]) =>
            inner !== null &&
            inner !== undefined &&
            inner !== "" &&
            !isRecordNoise(key, inner) &&
            !PAGING.test(snakeCase(key)),
    )
    if (rest.length !== 1) return value
    const [key, inner] = rest[0]
    if (typeof inner === "object") return unwrapped(parseStepOutput(inner))
    const isText = typeof inner === "string" && /^(?:content|data|output|result|text)$/.test(key)
    return isText ? parseStepOutput(inner) : value
}

/** A tool's result without its wrappers. */
export const stepResult = (output: unknown): unknown => unwrapped(parseStepOutput(output))

const isIds = (value: unknown): boolean =>
    typeof value === "string" ? UUID.test(value) : Array.isArray(value) && value.every(isIds)

/** The file a call writes is in the change cards, so its line names only the file. */
const FILE_BODY = new Set(["content", "edits", "new_string", "old_string"])

/** How long to wait: "600000" says nothing to a reader. */
const HOW_LONG = /(?:^|_)timeout(?:_|$)|_ms$/

/** What a call was asked, without what its sentence or a card already says. */
export const stepInput = (input: unknown, {isFile = false, isAppTool = false} = {}): unknown => {
    if (!isFields(input)) return input
    if (isAppTool) return input.arguments
    const asked = Object.entries(input).filter(
        ([key, value]) =>
            !isIds(value) &&
            !PAGING.test(snakeCase(key)) &&
            !HOW_LONG.test(snakeCase(key)) &&
            !(isFile && FILE_BODY.has(key)),
    )
    return Object.fromEntries(
        asked.map(([key, value]) => [
            key,
            isFile && typeof value === "string" ? withoutAgentRoot(value) : value,
        ]),
    )
}

/** One level of a value, ready to draw. */
export const readStepValue = (value: unknown): StepValue => {
    if (Array.isArray(value)) {
        const items = value.filter((item) => !isEmpty(item))
        const words = items.map((item) => (isScalar(item) ? String(item) : onlyName(item)))
        if (words.every((word) => word !== null))
            return words.length ? {kind: "words", words} : {kind: "none"}
        return {kind: "items", items}
    }
    if (isEmpty(value)) return {kind: "none"}
    if (isFields(value)) {
        const fields = fieldsOf(value)
        const rest = fields.filter(({key}) => key !== nameKeyOf(value))
        return {kind: "record", name: nameOf(value), fields, rest}
    }
    const {shape, value: drawn} = detectValueShape(value)
    switch (shape) {
        case "boolean":
            return {kind: "flag", on: Boolean(drawn)}
        case "number":
            return {
                kind: "text",
                text: typeof drawn === "number" ? formatShapeNumber(drawn) : String(drawn),
            }
        case "url":
            return {kind: "link", url: String(drawn).trim()}
        case "markdown":
        case "text-long":
            return {kind: "long", text: String(drawn), markdown: shape === "markdown"}
        default: {
            const text = String(value)
            if (text.includes("\n")) return {kind: "long", text, markdown: false}
            return dateOf(text) ?? {kind: "text", text}
        }
    }
}

/** A value that already has a name beside it: `{id, version: "3"}` is 3. A lone yes or no still
 * needs its own field's name. */
export const readNamedValue = (value: unknown): StepValue => {
    const read = readStepValue(value)
    if (read.kind !== "record" || read.name !== null || read.fields.length !== 1) return read
    const [only] = read.fields
    return typeof only.value === "boolean" ? read : readNamedValue(only.value)
}

/** A line longer than this is not a summary. */
const SUMMARY_CHARS = 300

/** A record on one line: "example/shop, 128". Null when a part of it is nested or long. */
export const summaryOf = (value: unknown): string | null => {
    const read = readNamedValue(value)
    if (read.kind === "text") return read.text
    if (read.kind === "link") return read.url
    if (read.kind === "words") return read.words.join(", ")
    if (read.kind !== "record") return null
    const parts = read.fields.map(({label, value: part}) => {
        if (part === false) return ""
        if (part === true) return label
        if (Array.isArray(part) && part.every(isScalar)) return part.join(", ")
        return isScalar(part) && !String(part).includes("\n") ? String(part) : null
    })
    if (parts.some((part) => part === null)) return null
    const line = parts.filter(Boolean).join(", ")
    return line && line.length <= SUMMARY_CHARS ? line : null
}

export interface StepItem {
    name: string
    /** The app it belongs to, by its catalog key. */
    app: string | null
    status: StepItemStatus | null
}

export type StepItemStatus =
    | {kind: "connected"}
    /** The connection broke: the person has to connect it again. */
    | {kind: "reconnect"}
    | {kind: "words"; words: string; needsYou: boolean}

const NEEDS_YOU = /^(?:needs?_|requires?_|waiting|awaiting|expired|disconnected|paused_for)/

const textAt = (record: Fields, ...keys: string[]): string | null => {
    const value = keys.map((key) => record[key]).find((found) => typeof found === "string" && found)
    return typeof value === "string" ? value : null
}

const statusOf = (item: Fields): StepItemStatus | null => {
    const {flags} = item
    if (item.integration_key && isFields(flags) && typeof flags.is_valid === "boolean")
        return {kind: flags.is_valid && flags.is_active !== false ? "connected" : "reconnect"}
    const status = textAt(item, "status", "state")
    if (!status) return null
    return {
        kind: "words",
        words: plainWords(status),
        needsYou: NEEDS_YOU.test(snakeCase(status)),
    }
}

/** An item of a list as one row: its name, its app and its status. */
export const readStepItem = (item: unknown): StepItem => {
    if (!isFields(item))
        return {name: summaryOf(item) ?? JSON.stringify(item), app: null, status: null}
    const status = statusOf(item)
    const rest = fieldsOf(item).filter(({value}) => isScalar(value) && typeof value !== "boolean")
    const name =
        nameOf(item) ??
        rest
            .slice(0, 3)
            .map(({value}) => String(value))
            .join(", ")
    return {
        name: name || (JSON.stringify(item) ?? ""),
        app: textAt(item, "integration_key", "integration"),
        status,
    }
}
