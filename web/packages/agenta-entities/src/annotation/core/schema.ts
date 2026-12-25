/**
 * Annotation Entity Schemas
 *
 * Zod schemas for validation and type safety of Annotation entities.
 * The entity shape maps to the backend simple trace payload used to persist
 * annotations via `POST /simple/traces/`.
 *
 * Annotations are keyed by a composite `{trace_id, span_id}` pair.
 * Use `encodeAnnotationId` / `decodeAnnotationId` to convert between
 * the pair and a single string key for atom families.
 *
 * @packageDocumentation
 */

import {z} from "zod"

// ============================================================================
// ENUMS
// ============================================================================

/**
 * Annotation channel — how the annotation was submitted.
 * Maps to backend `SimpleTraceChannel` (otlp | web | sdk | api).
 */
export const annotationChannelSchema = z.enum(["otlp", "web", "sdk", "api"])

/**
 * Annotation kind — purpose of the annotation.
 * Maps to backend `SimpleTraceKind` (adhoc | eval | play).
 */
export const annotationKindSchema = z.enum(["adhoc", "eval", "play"])

/**
 * Annotation origin — how the annotation was created.
 * Maps to backend `AnnotationOrigin`.
 */
export const annotationOriginSchema = z.enum(["custom", "human", "auto"])

// ============================================================================
// SUB-SCHEMAS
// ============================================================================

/**
 * A link to a trace/span pair.
 * Annotations use links to reference the invocation they annotate.
 */
export const annotationLinkSchema = z.object({
    trace_id: z.string().optional(),
    span_id: z.string().optional(),
    attributes: z.record(z.string(), z.unknown()).optional(),
})

/** Links keyed by role; a create answers a list with the role in each `attributes.key`. */
export const annotationLinksSchema = z.preprocess(
    (links) =>
        Array.isArray(links)
            ? Object.fromEntries(
                  links.map((link, index) => {
                      const role = (link as {attributes?: {key?: unknown}} | null)?.attributes?.key
                      return [typeof role === "string" && role ? role : String(index), link]
                  }),
              )
            : links,
    z.record(z.string(), annotationLinkSchema).optional(),
)

/**
 * A reference to another entity (evaluator, testset, testcase, etc.).
 */
export const annotationReferenceSchema = z.object({
    // The API reference (`Reference`) may carry only a slug, so `id` may be absent or null.
    // A null id reads as absent, so consumers keep one "no id" value.
    id: z
        .string()
        .nullish()
        .transform((id) => id ?? undefined)
        .optional(),
    slug: z.string().optional(),
    version: z.coerce.number().optional(),
    attributes: z.record(z.string(), z.unknown()).optional(),
})

/**
 * References attached to an annotation.
 * `evaluator` is required by the backend.
 */
export const annotationReferencesSchema = z.object({
    evaluator: annotationReferenceSchema,
    evaluator_revision: annotationReferenceSchema.optional(),
    testset: annotationReferenceSchema.optional(),
    testset_variant: annotationReferenceSchema.optional(),
    testset_revision: annotationReferenceSchema.optional(),
    testcase: annotationReferenceSchema.optional(),
    application: annotationReferenceSchema.optional(),
    application_variant: annotationReferenceSchema.optional(),
    application_revision: annotationReferenceSchema.optional(),
    evaluator_variant: annotationReferenceSchema.optional(),
    query: annotationReferenceSchema.optional(),
    query_variant: annotationReferenceSchema.optional(),
    query_revision: annotationReferenceSchema.optional(),
})

/**
 * Annotation metadata (name, description, tags).
 */
export const annotationMetaSchema = z.object({
    name: z.string().optional(),
    description: z.string().optional(),
    // Strict on purpose: an edit sends `meta` back whole, so an annotation whose tags this
    // schema dropped would lose them on the first score change.
    tags: z.array(z.string()).optional(),
    // A person's review of an automatic evaluator's result: their answer and their note.
    verdict: z.enum(["agree", "disagree"]).optional().catch(undefined),
    note: z.string().optional().catch(undefined),
})

/**
 * Annotation data payload — contains output values.
 */
export const annotationDataSchema = z.object({
    outputs: z.record(z.string(), z.unknown()).optional(),
})

// ============================================================================
// ANNOTATION SCHEMA
// ============================================================================

/**
 * Annotation entity schema.
 * Maps to backend `Annotation(SimpleTrace, Link)`.
 *
 * Keyed by the composite `{trace_id, span_id}` pair.
 */
export const annotationSchema = z.object({
    // Identity (composite key)
    trace_id: z.string(),
    span_id: z.string(),

    // Data payload
    data: annotationDataSchema,

    // Entity references
    references: annotationReferencesSchema.optional(),

    // Links to invocation traces (keyed by step key)
    links: annotationLinksSchema,

    // Classification — tolerate unknown/new backend values instead of dropping
    // the whole annotation. A classification we don't recognize degrades to
    // `undefined` rather than failing validation (which silently emptied the
    // annotation list, breaking testset sync from the annotation queue).
    channel: annotationChannelSchema.optional().catch(undefined),
    kind: annotationKindSchema.optional().catch(undefined),
    origin: annotationOriginSchema.optional().catch(undefined),

    // Metadata
    meta: annotationMetaSchema.optional(),

    // The judged session turn; only `POST /sessions/feedback/query` returns it.
    turn_id: z.string().optional(),

    // Timestamps & audit
    created_at: z.string().optional(),
    updated_at: z.string().optional(),
    created_by_id: z.string().optional(),
})

export type Annotation = z.infer<typeof annotationSchema>

// ============================================================================
// RESPONSE SCHEMAS
// ============================================================================

/**
 * Single annotation response envelope used by the annotation client abstraction.
 */
export const annotationResponseSchema = z.object({
    count: z.number().optional().default(0),
    annotation: annotationSchema.nullable().optional(),
})
export type AnnotationResponse = z.infer<typeof annotationResponseSchema>

/**
 * Multiple annotations response envelope used by the annotation client abstraction.
 */
export const annotationsResponseSchema = z.object({
    count: z.number().optional().default(0),
    annotations: z.array(annotationSchema).default([]),
})
export type AnnotationsResponse = z.infer<typeof annotationsResponseSchema>

// ============================================================================
// COMPOSITE KEY HELPERS
// ============================================================================

/**
 * Encode a `{traceId, spanId}` pair into a single string key for atom families.
 *
 * The colon separator is safe because trace/span IDs are hex or UUID strings.
 */
export function encodeAnnotationId(traceId: string, spanId: string): string {
    return `${traceId}:${spanId}`
}

/**
 * Decode a composite annotation ID back into `{traceId, spanId}`.
 */
export function decodeAnnotationId(compositeId: string): {traceId: string; spanId: string} {
    const colonIdx = compositeId.indexOf(":")
    if (colonIdx === -1) {
        throw new Error(`Invalid annotation composite ID: ${compositeId}`)
    }
    return {
        traceId: compositeId.slice(0, colonIdx),
        spanId: compositeId.slice(colonIdx + 1),
    }
}
