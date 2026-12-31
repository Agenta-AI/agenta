/**
 * The question form as an ordered list of STEPS — the model behind the docked elicitation card.
 *
 * `parseElicitationPayload` (./elicitation) answers "is this payload renderable at all"; this module
 * answers "what does the user see, one question at a time". The split matters: parse owns the wire
 * contract and may reject, and everything here is TOTAL over what parse accepts. `buildElicitationSteps`
 * never throws and never reports "unrenderable" — `errorText` stays reserved for a parse failure, so a
 * field shape this version doesn't render yet DEGRADES to a plain control instead of killing the run.
 *
 * It lives in this leaf package because both halves of the UI need it and neither may import the
 * other: the docked card is in @agenta/chat, the transcript marker that replays settled answers is
 * in @agenta/entity-ui, and entity-ui → chat is the workspace cycle the client-tool contract exists
 * to prevent (see ./clientTools).
 */
import dayjs from "./dayjs"
import {
    normalizeStringFormat,
    type ElicitationFieldSchema,
    type ElicitationRequestPayload,
} from "./elicitation"

/**
 * What the card renders for one question.
 *
 * `multiselect` is a real control: an array whose items carry an enum, rendered as toggle rows.
 * `list` is a chip field, and `date`/`date-time` are real pickers. `unsupported` is the only DEGRADE
 * lane left — see `buildElicitationSteps`.
 */
export type ElicitationStepKind =
    | "text"
    | "multiline"
    | "number"
    | "enum"
    | "boolean"
    | "multiselect"
    | "list"
    | "date"
    | "date-time"
    | "unsupported"

export interface ElicitationStepOption {
    value: string
    label: string
    /** `oneOf` explanation, revealed by the row's `?` affordance. */
    description?: string
}

export interface ElicitationStep {
    /** Schema property name — the key this answer is sent under. */
    name: string
    label: string
    kind: ElicitationStepKind
    required: boolean
    /** Sub-label under the question: the schema `description`, or a degrade hint like `YYYY-MM-DD`. */
    hint?: string
    options?: ElicitationStepOption[]
    /** Enum steps carry a trailing "Other" row: the dialect treats options as suggestions. */
    allowOther: boolean
    integer: boolean
    minimum?: number
    maximum?: number
    minLength?: number
    maxLength?: number
    pattern?: string
    default?: unknown
    /** A `text` step whose value has a known shape. Only `email` is enforced; `uri` rides along
     * for the hint and for anything later that wants to key on it. */
    format?: "email" | "uri"
    /**
     * Set when the wire asked for something richer than this version renders. The step still works —
     * this only records WHAT was flattened, so a follow-up can find every degrade site and so the
     * hint copy has something to key on. Cron is the last one: everything else grew a real control.
     */
    degraded?: "cron"
}

export interface ElicitationForm {
    message: string
    steps: ElicitationStep[]
    /**
     * `x-ag-stepper: true` off the schema: the agent asked for one question at a time. The card
     * opens a form of several questions in that layout instead of all questions on one screen,
     * unless the person already picked a layout in this browser.
     */
    prefersStepper: boolean
}

/** Hint copy for a shape the field itself can't show, so the user still knows what to type. */
const CRON_HINT = "5 fields, e.g. 0 9 * * 1-5"
const FORMAT_HINTS: Record<NonNullable<ElicitationStep["format"]>, string> = {
    email: "you@example.com",
    uri: "https://…",
}

const titleOf = (name: string, field: ElicitationFieldSchema): string => field.title?.trim() || name

/**
 * Options for an enum step. Parse already mirrored `oneOf` consts into `enum`, so `enum` is the
 * source of truth for VALUES and `oneOf` only contributes labels and descriptions.
 */
const optionsOf = (field: ElicitationFieldSchema): ElicitationStepOption[] | undefined => {
    const values = field.enum ?? field.items?.enum
    if (!values?.length) return undefined
    const meta = new Map(
        (field.oneOf ?? field.items?.oneOf ?? []).map((option) => [option.const, option]),
    )
    return values.map((value) => {
        const option = meta.get(value)
        return {
            value,
            label: option?.title?.trim() || value,
            ...(option?.description ? {description: option.description} : {}),
        }
    })
}

/**
 * A nested quantifier — `(a+)+`, `(a*)*`, `(a+)*` — is the classic catastrophic-backtracking shape,
 * and `pattern` reaches us from a schema the MODEL wrote. Rather than hand `RegExp.test` something
 * that can pin the browser thread on a crafted answer, screen those out and let the value through
 * unchecked: an unenforced constraint the agent can re-ask about beats a frozen tab.
 */
const isCatastrophicPattern = (pattern: string): boolean => {
    // Scanned by hand rather than matched with a regex: the regex that screened for this shape
    // was itself polynomial on a crafted pattern, which is the same bug one level up (CodeQL 311).
    const quantified: boolean[] = []
    let depth = 0
    // Inside a character class `+`, `*` and `{` are literals, so `(a[+])+` holds no inner
    // quantifier and must stay enforced.
    let inClass = false
    for (let i = 0; i < pattern.length; i++) {
        const char = pattern[i]
        if (char === "\\") {
            i++
            continue
        }
        if (inClass) {
            if (char === "]") inClass = false
            continue
        }
        if (char === "[") {
            inClass = true
            continue
        }
        if (char === "(") {
            quantified.push(false)
            depth++
            continue
        }
        if (char === ")") {
            const inner = quantified.pop() ?? false
            depth--
            const next = pattern[i + 1]
            if (inner && (next === "+" || next === "*" || next === "{")) return true
            continue
        }
        if ((char === "+" || char === "*" || char === "{") && depth > 0)
            quantified[quantified.length - 1] = true
    }
    return false
}

/**
 * One `@` with something either side, and a dot inside the domain. Written as index arithmetic
 * rather than the obvious `/^[^\s@]+@[^\s@]+\.[^\s@]+$/`, whose two adjacent greedy runs are
 * polynomial on input like `a@` followed by many `!.` (CodeQL 312).
 */
const isEmailShaped = (text: string): boolean => {
    const at = text.indexOf("@")
    if (at <= 0 || at !== text.lastIndexOf("@") || at === text.length - 1) return false
    if (/\s/.test(text)) return false
    const domain = text.slice(at + 1)
    const dot = domain.lastIndexOf(".")
    return dot > 0 && dot < domain.length - 1
}

/** Numeric hint from the schema bounds, so the design's `1–90 days` reads true. */
const rangeHint = (field: ElicitationFieldSchema): string | undefined => {
    const {minimum: min, maximum: max} = field
    if (min !== undefined && max !== undefined) return `${min}–${max}`
    if (min !== undefined) return `${min} or more`
    if (max !== undefined) return `${max} or less`
    return undefined
}

const buildStep = (
    name: string,
    field: ElicitationFieldSchema,
    required: boolean,
): ElicitationStep => {
    const options = optionsOf(field)
    const format = normalizeStringFormat(field.format)
    const base = {
        name,
        label: titleOf(name, field),
        required,
        allowOther: false,
        integer: field.type === "integer",
        ...(field.minimum !== undefined ? {minimum: field.minimum} : {}),
        ...(field.maximum !== undefined ? {maximum: field.maximum} : {}),
        ...(field.minLength !== undefined ? {minLength: field.minLength} : {}),
        ...(field.maxLength !== undefined ? {maxLength: field.maxLength} : {}),
        ...(field.pattern !== undefined ? {pattern: field.pattern} : {}),
        ...(field.default !== undefined ? {default: field.default} : {}),
    }
    // A fallback hint replaces the schema description only when there is no description: the
    // author's own words beat a generic format reminder.
    const withHint = (
        step: Omit<ElicitationStep, "kind" | "hint">,
        kind: ElicitationStepKind,
        fallbackHint?: string,
    ): ElicitationStep => {
        const hint = field.description?.trim() || fallbackHint
        return {...step, kind, ...(hint ? {hint} : {})}
    }

    // The dialect's only array shape is string items. With an enum there is something to offer as
    // toggle rows; without one there is nothing to list, so entries are collected as chips.
    if (field.type === "array") {
        if (options?.length) {
            // A required list never says "Pick any": one pick is the least it takes.
            const hint = base.required ? "Pick one or more" : "Pick any"
            return {...withHint(base, "multiselect", hint), options, allowOther: true}
        }
        return withHint(base, "list", "One per entry")
    }

    if (field.type === "boolean") return withHint(base, "boolean")

    if (field.type === "number" || field.type === "integer") {
        return withHint(base, "number", rangeHint(field))
    }

    if (options?.length) {
        // Options are SUGGESTIONS in this dialect, never a hard constraint — every enum keeps an
        // escape hatch.
        return {...withHint(base, "enum"), options, allowOther: true}
    }

    if (format === "multiline") return withHint(base, "multiline")
    if (format === "date" || format === "date-time") return withHint(base, format)
    if (format === "cron") return {...withHint(base, "text", CRON_HINT), degraded: "cron"}
    if (format === "email" || format === "uri")
        return {...withHint(base, "text", FORMAT_HINTS[format]), format}

    if (field.type === "string") return withHint(base, "text")

    // Unreachable against what parse admits. It exists so a widened dialect degrades rather than
    // crashing: never required, never serialized.
    return withHint({...base, required: false}, "unsupported")
}

/**
 * The payload's questions: the required ones in the order of `required`, then the optional ones,
 * then optional multiline free text ("Anything to change?") last.
 *
 * The property order alone cannot be trusted: on the way from the harness to the API the
 * `properties` object can arrive with its keys sorted alphabetically, and when the agent sent no
 * `x-ag-order` the API builds one from that order. The `required` list is an array, so it keeps
 * the order the agent wrote. Inside the optional groups `x-ag-order` decides, so an
 * `x-ag-order` the agent sent itself is followed there.
 */
export function buildElicitationSteps(payload: ElicitationRequestPayload): ElicitationForm {
    const {properties} = payload.requestedSchema
    // A required name with no property behind it would reach `buildStep` with no field.
    const required = new Set(
        (payload.requestedSchema.required ?? []).filter((name) => Object.hasOwn(properties, name)),
    )
    const order = payload.requestedSchema["x-ag-order"] ?? Object.keys(properties)
    const isFreeText = (name: string) =>
        normalizeStringFormat(properties[name].format) === "multiline"
    const optional = order.filter((name) => !required.has(name))
    const names = [
        ...required,
        ...optional.filter((name) => !isFreeText(name)),
        ...optional.filter(isFreeText),
    ]
    return {
        message: payload.message,
        steps: names.map((name) => buildStep(name, properties[name], required.has(name))),
        prefersStepper: payload.requestedSchema["x-ag-stepper"] === true,
    }
}

/** Values a step contributes before the user touches anything. */
export function initialStepValues(steps: ElicitationStep[]): Record<string, unknown> {
    const values: Record<string, unknown> = {}
    for (const step of steps) {
        if (step.kind === "unsupported" || step.default === undefined) continue
        values[step.name] = step.default
    }
    return values
}

/** Whether this step has an answer worth sending. `false` counts — only absence doesn't. */
export function isStepAnswered(step: ElicitationStep, value: unknown): boolean {
    if (step.kind === "unsupported") return false
    if (step.kind === "boolean") return typeof value === "boolean"
    if (Array.isArray(value)) return value.length > 0
    if (typeof value === "number") return Number.isFinite(value)
    return typeof value === "string" ? value.trim() !== "" : value !== undefined && value !== null
}

/**
 * Why an answer cannot be sent. A code, not words: the dock that shows it translates it. `limit`
 * is the bound the answer missed.
 */
export type ElicitationStepProblem =
    | {code: "pick-one"}
    | {code: "pick-some"}
    | {code: "required"}
    | {code: "whole-number"}
    | {code: "min"; limit: number}
    | {code: "max"; limit: number}
    | {code: "date"}
    | {code: "email"}
    | {code: "min-length"; limit: number}
    | {code: "max-length"; limit: number}
    | {code: "pattern"}

/**
 * The blocking problem with this answer, or null.
 *
 * Beyond `required` this enforces the bounds the dialect already carries (`minimum`/`maximum`,
 * `minLength`/`maxLength`, `pattern`).
 */
export function validateStep(step: ElicitationStep, value: unknown): ElicitationStepProblem | null {
    if (!isStepAnswered(step, value)) {
        if (!step.required) return null
        if (step.kind === "enum") return {code: "pick-one"}
        if (step.kind === "multiselect") return {code: "pick-some"}
        return {code: "required"}
    }

    if (step.kind === "number" && typeof value === "number") {
        if (step.integer && !Number.isInteger(value)) return {code: "whole-number"}
        if (step.minimum !== undefined && value < step.minimum)
            return {code: "min", limit: step.minimum}
        if (step.maximum !== undefined && value > step.maximum)
            return {code: "max", limit: step.maximum}
    }

    if (typeof value === "string") {
        const text = value.trim()
        // Cron and uri are not checked: a uri check rejected real addresses like "agenta.ai".
        if (step.kind === "date" || step.kind === "date-time") {
            if (!dayjs(text).isValid()) return {code: "date"}
        }
        if (step.format === "email" && !isEmailShaped(text)) return {code: "email"}
        if (step.minLength !== undefined && text.length < step.minLength)
            return {code: "min-length", limit: step.minLength}
        if (step.maxLength !== undefined && text.length > step.maxLength)
            return {code: "max-length", limit: step.maxLength}
        if (step.pattern !== undefined && !isCatastrophicPattern(step.pattern)) {
            try {
                if (!new RegExp(step.pattern).test(text)) return {code: "pattern"}
            } catch {
                // An author's bad regex must not block an otherwise fine answer.
            }
        }
    }

    return null
}

/** Turn what the control holds into what goes on the wire. Only `list` needs converting: a
 * multiselect already holds its `string[]`. */
export function parseStepValue(step: ElicitationStep, raw: unknown): unknown {
    if (step.kind !== "list") return raw
    if (Array.isArray(raw)) return raw
    if (typeof raw !== "string") return undefined
    const items = raw
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean)
    return items.length ? items : undefined
}

/** One answer as the review rows and the settled transcript summary print it. */
export function formatStepValue(step: ElicitationStep, value: unknown): string {
    if (!isStepAnswered(step, value)) return "Skipped"
    if (step.kind === "boolean") return value ? "Yes" : "No"
    if (step.kind === "date" || step.kind === "date-time") {
        const when = dayjs(String(value))
        if (when.isValid())
            return when.format(step.kind === "date" ? "YYYY-MM-DD" : "YYYY-MM-DD HH:mm")
    }
    const parsed = parseStepValue(step, value)
    if (Array.isArray(parsed)) return parsed.join(", ")
    if (step.kind === "enum") {
        const option = step.options?.find((candidate) => candidate.value === parsed)
        if (option) return option.label
    }
    return String(parsed)
}

/** Answered values, keyed by property name — what `accept` sends. Skipped keys are absent. */
export function collectStepContent(
    steps: ElicitationStep[],
    values: Record<string, unknown>,
): Record<string, unknown> {
    const content: Record<string, unknown> = {}
    for (const step of steps) {
        const value = values[step.name]
        if (!isStepAnswered(step, value)) continue
        const parsed = parseStepValue(step, value)
        if (parsed === undefined) continue
        content[step.name] = parsed
    }
    return content
}

/**
 * The property name behind a secret-shaped rejection, for the refusal panel's copy. Keyed to the
 * reason string `parseElicitationPayload` builds; null for every other rejection.
 */
export function parseSecretRefusal(reason: string): {property: string} | null {
    const match = /^property "(.+?)" is secret-shaped/.exec(reason)
    return match ? {property: match[1]} : null
}
