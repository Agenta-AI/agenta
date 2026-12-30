/**
 * Which agent version a trigger runs, resolved without guessing.
 *
 * The drawer offers two answers: "Latest" (the backend resolves the newest revision at tick time,
 * stored as `application_variant`) and a pinned revision (stored as `application_revision`).
 * Variant identity is part of what gets persisted, so an app with more than one variant cannot be
 * collapsed to "the" variant — reading it back out of storage is the only safe move on edit.
 */

interface StoredReference {
    id?: string | null
    slug?: string | null
    version?: string | null
    [key: string]: unknown
}
/** A trigger's stored `data.references`. */
type TriggerReferences = Record<string, StoredReference> | null | undefined

export type TriggerBindingMode = "latest" | "pinned"

/**
 * Which reference family a trigger is bound through. The backend accepts `application_*`,
 * `workflow_*` and `evaluator_*` as parallel families and REJECTS a payload that populates
 * more than one (`core/workflows/service.py`), so a binding has to remember which family it
 * was read from and write back into that same one. UI-created triggers use `application_*`;
 * SDK/API-created ones commonly use `workflow_*`.
 */
export type TriggerReferenceFamily = "application" | "workflow"

const FAMILY_KEYS: Record<
    TriggerReferenceFamily,
    {artifact: string; variant: string; revision: string}
> = {
    application: {
        artifact: "application",
        variant: "application_variant",
        revision: "application_revision",
    },
    workflow: {artifact: "workflow", variant: "workflow_variant", revision: "workflow_revision"},
}

/**
 * Assemble `data.references`. "Latest" binds the variant so the backend resolves the newest
 * revision on each run; pinning binds the revision itself. Falling back to the stored family
 * keeps a binding the picker can't represent (slug-only, artifact-only) intact on save.
 */
export function buildTriggerReferences(
    binding: TriggerBinding,
    stored?: TriggerReferences,
): TriggerReferences {
    // Write back into the family this binding was read from — migrating a `workflow_*` trigger
    // to `application_*` would change how the backend resolves it.
    const keys = FAMILY_KEYS[binding.family ?? "application"]
    const references: Record<string, {id: string}> = {}
    if (binding.workflowId) references[keys.artifact] = {id: binding.workflowId}
    if (binding.mode === "pinned" && binding.revisionId) {
        references[keys.revision] = {id: binding.revisionId}
    } else if (binding.variantId) {
        references[keys.variant] = {id: binding.variantId}
    }
    return Object.keys(references).length ? references : (stored ?? undefined)
}

export interface TriggerBinding {
    mode: TriggerBindingMode
    /** The application artifact. */
    workflowId: string | null
    variantId: string | null
    /** Set only when `mode` is "pinned". */
    revisionId: string | null
    /** The reference family to read from and write back into. */
    family: TriggerReferenceFamily
}

export const EMPTY_BINDING: TriggerBinding = {
    mode: "latest",
    workflowId: null,
    variantId: null,
    revisionId: null,
    family: "application",
}

/**
 * Read a stored `data.references` family back into a binding. A pinned reference names the
 * revision but not always its variant.
 */
export function parseStoredBinding(references: TriggerReferences): TriggerBinding {
    if (!references) return EMPTY_BINDING
    // A trigger written through the SDK usually binds `workflow_*`; the drawer used to read
    // only `application_*` and rendered those as unbound (blank, disabled version picker).
    const family: TriggerReferenceFamily =
        (references.application ??
        references.application_variant ??
        references.application_revision)
            ? "application"
            : (references.workflow ?? references.workflow_variant ?? references.workflow_revision)
              ? "workflow"
              : "application"
    const keys = FAMILY_KEYS[family]
    const workflowId = references[keys.artifact]?.id ?? null
    const revisionId = references[keys.revision]?.id ?? null
    if (revisionId) return {mode: "pinned", workflowId, variantId: null, revisionId, family}
    const variantId = references[keys.variant]?.id ?? null
    return {mode: "latest", workflowId, variantId, revisionId: null, family}
}
