/**
 * Annotation API Functions
 *
 * HTTP API functions for Annotation entities backed by `simple/traces`.
 * These are pure functions with no Jotai dependencies.
 *
 * Base endpoint: `/simple/traces/`
 *
 * @packageDocumentation
 */

import {getSessionsClient, getTracesClient} from "@agenta/sdk/resources"
import {getAgentaApiUrl, axios} from "@agenta/shared/api"
import type {AgentaApi} from "@agentaai/api-client"
import {z} from "zod"

// See testcase/api/api.ts for rationale — the shared barrel pulls in CSS deps.
import {safeParseWithLogging} from "../../shared/utils/zodSchema"
import {annotationSchema, type Annotation, type AnnotationsResponse} from "../core"
import type {
    AnnotationDetailParams,
    AnnotationQueryParams,
    CreateAnnotationPayload,
    UpdateAnnotationPayload,
} from "../core"

const simpleTraceResponseSchema = z.object({
    count: z.number().optional().default(0),
    trace: annotationSchema.nullable().optional(),
})

// `traces` is parsed as raw items and filtered to valid annotations by
// `parseAnnotationTraces` — see that function for why we can't use
// `z.array(annotationSchema)` directly.
const simpleTracesResponseSchema = z.object({
    count: z.number().optional().default(0),
    traces: z.array(z.unknown()).optional().default([]),
})

/**
 * Filter a raw `/simple/traces/query` `traces` array down to valid annotations.
 *
 * The endpoint returns every simple-trace that references the queried entity —
 * for a testcase filter that includes the application *invocation* trace
 * alongside the annotations. Invocation traces are not annotation-shaped
 * (`data.outputs` is a plain string, `references.evaluator` is absent), so a
 * strict `z.array(annotationSchema)` failed the whole array on the first
 * non-annotation element and `queryAnnotations` then silently returned zero
 * annotations. Parsing element-by-element keeps the valid annotations and drops
 * the rest, instead of dropping everything.
 */
export function parseAnnotationTraces(items: unknown): Annotation[] {
    if (!Array.isArray(items)) return []

    const annotations: Annotation[] = []
    for (const item of items) {
        const parsed = annotationSchema.safeParse(item)
        if (parsed.success) {
            annotations.push(parsed.data)
        }
    }
    return annotations
}

// ============================================================================
// CREATE
// ============================================================================

/**
 * Create a new annotation.
 *
 * Endpoint: `POST /simple/traces/`
 */
export async function createAnnotation(
    projectId: string,
    payload: CreateAnnotationPayload,
): Promise<Annotation | null> {
    if (!projectId) return null

    const response = await axios.post(
        `${getAgentaApiUrl()}/simple/traces/`,
        {trace: payload},
        {params: {project_id: projectId}},
    )

    const validated = safeParseWithLogging(
        simpleTraceResponseSchema,
        response.data,
        "[createAnnotation]",
    )
    return validated?.trace ?? null
}

// ============================================================================
// FETCH (Single)
// ============================================================================

/**
 * Fetch all annotations for a specific trace/span pair.
 *
 * Uses `POST /simple/traces/query` because multiple annotation traces
 * can exist per invocation trace/span pair.
 */
export async function fetchAnnotation({
    projectId,
    traceId,
    spanId,
}: AnnotationDetailParams): Promise<AnnotationsResponse> {
    if (!projectId || !traceId) {
        return {count: 0, annotations: []}
    }

    const link: {trace_id: string; span_id?: string} = {trace_id: traceId}
    if (spanId) {
        link.span_id = spanId
    }

    return queryAnnotations({
        projectId,
        annotationLinks: [link],
    })
}

// ============================================================================
// UPDATE
// ============================================================================

/**
 * Update an existing annotation.
 *
 * Endpoint: `PATCH /simple/traces/{traceId}/{spanId}`
 */
export async function updateAnnotation(
    projectId: string,
    traceId: string,
    spanId: string | undefined,
    payload: UpdateAnnotationPayload,
): Promise<Annotation | null> {
    if (!projectId || !traceId) return null

    const path = `${getAgentaApiUrl()}/simple/traces/${traceId}`

    const response = await axios.patch(
        path,
        {trace: payload.annotation},
        {params: {project_id: projectId}},
    )

    const validated = safeParseWithLogging(
        simpleTraceResponseSchema,
        response.data,
        "[updateAnnotation]",
    )
    return validated?.trace ?? null
}

// ============================================================================
// DELETE
// ============================================================================

/**
 * Delete an annotation.
 *
 * Endpoint: `DELETE /simple/traces/{traceId}/{spanId}`
 */
export async function deleteAnnotation(
    projectId: string,
    traceId: string,
    spanId?: string,
): Promise<void> {
    if (!projectId || !traceId) return

    const path = `${getAgentaApiUrl()}/simple/traces/${traceId}`

    await axios.delete(path, {
        params: {project_id: projectId},
    })
}

// ============================================================================
// QUERY (Batch)
// ============================================================================

/**
 * Query annotations by trace/span links or annotation filters.
 *
 * Endpoint: `POST /simple/traces/query`
 *
 * This wrapper keeps annotation-oriented naming for callers while translating
 * request/response envelopes to the backend `simple/traces` contract. Callers can:
 * - pass `annotationLinks` with `{trace_id, span_id}` pairs, or
 * - pass an `annotation` filter object, such as `references.testcase.id`
 */
export async function queryAnnotations({
    projectId,
    annotationLinks,
    annotation,
    windowing,
}: AnnotationQueryParams): Promise<AnnotationsResponse> {
    const hasLinks = (annotationLinks?.length ?? 0) > 0
    const hasAnnotationFilter = !!annotation

    if (!projectId || (!hasLinks && !hasAnnotationFilter)) {
        return {count: 0, annotations: []}
    }

    const body: Record<string, unknown> = {}
    if (hasLinks) {
        body.links = annotationLinks
    }
    if (annotation) {
        body.trace = annotation
    }
    if (windowing) {
        body.windowing = windowing
    }

    const response = await axios.post(`${getAgentaApiUrl()}/simple/traces/query`, body, {
        params: {project_id: projectId},
    })

    const validated = safeParseWithLogging(
        simpleTracesResponseSchema,
        response.data,
        "[queryAnnotations]",
    )
    // `parseAnnotationTraces` drops non-annotation rows (e.g. the invocation
    // trace the testcase query returns alongside annotations), so derive `count`
    // from the filtered list rather than the unfiltered backend payload — else
    // `count > annotations.length` and annotation-oriented callers break.
    const annotations = parseAnnotationTraces(validated?.traces)
    return {
        count: annotations.length,
        annotations,
    }
}

/**
 * The annotations that link one of `traceIds`, by trace id alone (any span of the trace).
 *
 * The links filter of `/simple/traces/query` needs a span id in each link, so this reads the
 * linking annotation spans with `/spans/query` (which takes partial links) first.
 */
export async function queryAnnotationsByInvocationLink({
    projectId,
    traceIds,
    windowing: annotationWindowing,
}: {
    projectId: string
    traceIds: readonly string[]
    windowing?: AnnotationQueryParams["windowing"]
}): Promise<AnnotationsResponse> {
    if (!projectId || traceIds.length === 0) {
        return {count: 0, annotations: []}
    }

    // Step 1: Find annotation spans that link to one of the invocation trace ids.
    // The links column stores marshalled OTelLink objects like:
    //   {"trace_id": "uuid", "span_id": "hex16", "attributes.key": "invocation"}
    // PostgreSQL @> containment matches partial objects, so matching on trace_id alone works.
    const spansBody = {
        filtering: {
            operator: "and",
            conditions: [
                // Only annotation traces
                {
                    field: "attributes",
                    key: "ag.type.trace",
                    value: "annotation",
                    operator: "is",
                },
                // Links contain one of the invocation trace ids
                {
                    field: "links",
                    operator: "in",
                    value: traceIds.map((traceId) => ({trace_id: traceId})),
                },
            ],
        },
    }

    // The API returns one page per call (it has a default and a maximum limit) and a
    // `windowing` cursor while more pages remain.
    const spans: {trace_id?: string}[] = []
    let windowing: unknown = undefined
    // A safety stop: 100 pages of 100 annotations each.
    let pages = 0
    do {
        const spansResponse = await axios.post(
            `${getAgentaApiUrl()}/spans/query`,
            windowing ? {...spansBody, windowing} : spansBody,
            {params: {project_id: projectId}},
        )
        spans.push(...(spansResponse.data?.spans ?? []))
        windowing = spansResponse.data?.windowing
        pages += 1
    } while (windowing && pages < 100)
    if (spans.length === 0) {
        return {count: 0, annotations: []}
    }

    // Step 2: Extract annotation trace_ids and fetch full annotation data
    const annotationTraceIds: {trace_id: string}[] = []
    const seen = new Set<string>()
    for (const span of spans) {
        const tid = span.trace_id
        if (tid && !seen.has(tid)) {
            seen.add(tid)
            annotationTraceIds.push({trace_id: tid})
        }
    }

    if (annotationTraceIds.length === 0) {
        return {count: 0, annotations: []}
    }

    return queryAnnotations({
        projectId,
        annotationLinks: annotationTraceIds,
        windowing: annotationWindowing,
    })
}

// ============================================================================
// CHAT FEEDBACK
// ============================================================================

/** The evaluator every chat feedback names, in every project. */
export const CHAT_FEEDBACK_EVALUATOR_SLUG = "chat-feedback"

export type ChatFeedbackRating = "good" | "bad"

/** A rating and a comment ("" when none). */
export interface ChatFeedbackValue {
    rating: ChatFeedbackRating
    comment: string
}

const sessionFeedbackResponseSchema = z.object({
    annotations: z.array(annotationSchema),
})

const simpleTraceLinkResponseSchema = z.object({
    count: z.number().optional().default(0),
})

/** The references as the API takes them: the schema reads `version` as a number, the API wants a string. */
const toApiReferences = (references: Annotation["references"]) =>
    references &&
    (Object.fromEntries(
        Object.entries(references).map(([key, reference]) => [
            key,
            reference?.version === undefined
                ? reference
                : {...reference, version: String(reference.version)},
        ]),
    ) as AgentaApi.SimpleTraceEdit["references"])

const chatFeedbackOutputs = ({rating, comment}: ChatFeedbackValue) => ({rating, comment})

/** The waits between tries while a just-created feedback is not stored yet (about 3 s in all). */
export const CHAT_FEEDBACK_STORE_WAITS_MS = [400, 600, 900, 1100]

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * A create is queued before it reaches storage, and until then an edit or a delete of that
 * trace finds nothing and answers `count: 0`. Try again for a short while; null when it never shows.
 */
async function retryUntilStored<T>(attempt: () => Promise<T | null>): Promise<T | null> {
    for (const delay of [...CHAT_FEEDBACK_STORE_WAITS_MS, null]) {
        const result = await attempt()
        if (result !== null) return result
        if (delay === null) break
        await wait(delay)
    }
    return null
}

/** Save feedback on one session turn (`POST /simple/traces/`, turn scope). Throws on failure. */
export async function createChatFeedback({
    projectId,
    sessionId,
    turnId,
    value,
}: {
    projectId: string
    sessionId: string
    turnId: string
    value: ChatFeedbackValue
}): Promise<Annotation> {
    const response = await getTracesClient().createSimpleTrace(
        {
            trace: {
                origin: "human",
                kind: "adhoc",
                channel: "web",
                data: {outputs: chatFeedbackOutputs(value)},
                references: {evaluator: {slug: CHAT_FEEDBACK_EVALUATOR_SLUG}},
                scope: "turn",
                session_id: sessionId,
                turn_id: turnId,
                links: [],
            },
        },
        {queryParams: {project_id: projectId}},
    )
    const annotation = safeParseWithLogging(
        simpleTraceResponseSchema,
        response,
        "[createChatFeedback]",
    )?.trace
    if (!annotation) throw new Error("createChatFeedback: the response has no annotation")
    return annotation
}

/** Change a saved feedback (`PATCH /simple/traces/{trace_id}`); resends what the edit replaces. */
export async function editChatFeedback({
    projectId,
    annotation,
    value,
}: {
    projectId: string
    annotation: Annotation
    value: ChatFeedbackValue
}): Promise<Annotation> {
    const trace: AgentaApi.SimpleTraceEdit = {
        data: {outputs: chatFeedbackOutputs(value)},
        references: toApiReferences(annotation.references),
        links: (annotation.links ?? []) as AgentaApi.SimpleTraceEdit["links"],
        ...(annotation.meta ? {meta: annotation.meta as AgentaApi.SimpleTraceEdit["meta"]} : {}),
    }
    const edited = await retryUntilStored(async () => {
        const response = await getTracesClient().editSimpleTrace(
            {trace_id: annotation.trace_id, trace},
            {queryParams: {project_id: projectId}},
        )
        const parsed = safeParseWithLogging(
            simpleTraceResponseSchema,
            response,
            "[editChatFeedback]",
        )
        if (!parsed) throw new Error("editChatFeedback: the response does not parse")
        return parsed.trace ?? null
    })
    if (!edited) throw new Error("editChatFeedback: the feedback is not stored")
    return {
        ...annotation,
        ...edited,
        turn_id: annotation.turn_id,
        data: {outputs: chatFeedbackOutputs(value)},
    }
}

/**
 * Remove a saved chat feedback (`DELETE /simple/traces/{trace_id}`). A record that never shows
 * is already gone. Throws on failure.
 */
export async function deleteChatFeedback({
    projectId,
    traceId,
}: {
    projectId: string
    traceId: string
}): Promise<void> {
    await retryUntilStored(async () => {
        const response = await getTracesClient().deleteSimpleTrace(
            {trace_id: traceId},
            {queryParams: {project_id: projectId}},
        )
        const parsed = safeParseWithLogging(
            simpleTraceLinkResponseSchema,
            response,
            "[deleteChatFeedback]",
        )
        if (!parsed) throw new Error("deleteChatFeedback: the response does not parse")
        return parsed.count > 0 ? true : null
    })
}

/** The caller's own feedback on one session (`POST /sessions/feedback/query`). Throws on failure. */
export async function querySessionChatFeedback({
    projectId,
    sessionId,
    abortSignal,
}: {
    projectId: string
    sessionId: string
    abortSignal?: AbortSignal
}): Promise<Annotation[]> {
    const response = await getSessionsClient().querySessionFeedback(
        {session_id: sessionId},
        {queryParams: {project_id: projectId}, abortSignal},
    )
    const validated = safeParseWithLogging(
        sessionFeedbackResponseSchema,
        response,
        "[querySessionChatFeedback]",
    )
    // An unreadable answer is not "no feedback": a click on it would create a second record.
    if (!validated) throw new Error("querySessionChatFeedback: the response does not parse")
    return validated.annotations
}
