/**
 * connectionUtils
 *
 * Pure helpers for the agent template's model + credential connection (the `agent.llm` object,
 * the `ModelRef` shape from the provider-model-auth project). In this POC the llm value is ALWAYS a
 * structured object — `{provider, model, extras?, connection?: {mode, slug?}}` — never a free-text
 * string. The harness-filtered unified picker (provider + model + authentication + connection) is
 * the only way to set it, and it always produces this object. These helpers translate between the
 * form fields the AgentTemplateControl renders and that on-the-wire object.
 *
 * The per-harness capability surface (which providers/models/connection-modes a harness can reach)
 * is published on the `/inspect` response `meta.harness_capabilities`; the frontend renders from it
 * via the passed-in `HarnessCapabilitiesMap` rather than a static FE copy. When the map is absent
 * (older agents, a standalone control) the helpers fall back permissively.
 *
 * They live in their own module (not inline in AgentTemplateControl) so the package unit tests can
 * import and exercise them without a React harness.
 *
 * Design: docs/design/agent-workflows/projects/agent-model-picker/ (the picker UX + inspect model
 * list) and provider-model-auth/design.md (Concern 1: ModelRef; Concern 3b: per-harness gating).
 */

import {
    bareModelId,
    connectionNamespaceFrom,
    connectionScopeFrom,
    explicitAgentConnection,
    isBedrockClaudeProfile,
    type AgentConnectionNamespace,
    type SecretOwnerScope,
} from "@agenta/entities/secret"
import type {
    HarnessCapabilities,
    HarnessCapabilitiesMap,
    ModelCatalogEntry,
} from "@agenta/entities/workflow"

import {taglineFromFacts} from "./modelTagline"

export type {HarnessCapabilities, HarnessCapabilitiesMap, ModelCatalogEntry}

/**
 * A connection mode: where the credential comes from. Two modes only — `agenta` (a vault
 * connection; project-default when no slug, named when a slug is set) and `self_managed`
 * (Agenta injects nothing). There is no separate `default` mode.
 */
export type ConnectionMode = "agenta" | "self_managed"

/** The connection fields the form edits, read back from `config.model`. */
export interface ConnectionFields {
    /** Logical provider family (e.g. "openai", "anthropic"); null when not yet picked. */
    provider: string | null
    /** Credential mode. Defaults to "agenta" (the project default). */
    mode: ConnectionMode
    /**
     * The connection record this run uses. On an `agenta` connection it names a stored key; on a
     * `self_managed` one it names a stored SUBSCRIPTION sign-in. Null on a self-managed run that
     * uses whatever login the deployment mounted, which is the pre-subscription behaviour.
     */
    slug: string | null
    /** The gateway namespace an `agenta` slug was picked from; null lets the gateway infer it. */
    namespace: AgentConnectionNamespace | null
    /** Whose connection the slug names; null reads as the project's. */
    scope: SecretOwnerScope | null
}

/** The structured `agent.llm` object shape (a subset; extra keys round-trip untouched). */
interface ModelRefObject {
    provider?: string | null
    model?: string | null
    extras?: Record<string, unknown>
    connection?: {
        mode?: string | null
        slug?: string | null
        namespace?: string | null
        scope?: string | null
    } | null
    [key: string]: unknown
}

function isModelRefObject(value: unknown): value is ModelRefObject {
    return typeof value === "object" && value !== null && !Array.isArray(value)
}

function coerceMode(mode: unknown): ConnectionMode {
    // Two modes only; anything else (including the removed "default") maps to "agenta", the
    // project default.
    return mode === "self_managed" ? "self_managed" : "agenta"
}

/**
 * The picked model id from a stored ModelRef. A legacy bare-string `model` is still read (so an
 * older stored config still populates the picker), but the form only ever writes a ModelRef.
 */
export function modelIdFromConfig(model: unknown): string | null {
    if (typeof model === "string") return model || null
    if (isModelRefObject(model)) {
        return typeof model.model === "string" ? model.model : null
    }
    return null
}

/**
 * The connection fields behind a stored ModelRef. A legacy bare string is read as the default
 * (agenta, no slug) connection with no provider; an object exposes its provider and connection.
 */
export function connectionFromConfig(model: unknown): ConnectionFields {
    if (isModelRefObject(model)) {
        const connection = isModelRefObject(model.connection) ? model.connection : {}
        return {
            provider: typeof model.provider === "string" ? model.provider : null,
            mode: coerceMode(connection.mode),
            slug: typeof connection.slug === "string" ? connection.slug : null,
            namespace: connectionNamespaceFrom(connection.namespace),
            scope: connectionScopeFrom(connection.scope),
        }
    }
    return {provider: null, mode: "agenta", slug: null, namespace: null, scope: null}
}

/**
 * The provider whose logo stands for a stored model. A built-in model's `provider` is the protocol
 * its route speaks (`openai`), not its vendor, so its logo comes from the id's vendor prefix
 * (`google/gemini-4-neon`), else the Agenta mark.
 */
export function modelIconProvider(model: unknown): string | null {
    const modelId = modelIdFromConfig(model)
    if (!modelId) return null
    const vendor = modelId.includes("/") ? modelId.split("/")[0] : null
    const connection = connectionFromConfig(model)
    if (connection.namespace === "builtin") return vendor ?? "agenta"
    return connection.provider ?? vendor
}

export interface ComposeModelValueArgs {
    modelId: string | null
    provider: string | null
    mode: ConnectionMode
    slug: string | null
    /** Written only beside an `agenta` slug; omitted, the gateway infers it from the slug. */
    namespace?: AgentConnectionNamespace | null
    /** Whose connection the slug names; written only for an organization connection. */
    scope?: SecretOwnerScope | null
    /**
     * The prior `agent.llm` value. When it is a structured object, its extra keys (notably
     * `extras`, set via the raw-JSON hatch) are carried through so a form edit never silently
     * drops them. The form-managed keys (model/provider/connection) are then overwritten.
     */
    existing?: unknown
}

const FORM_MANAGED_KEYS = new Set(["model", "provider", "connection"])

/**
 * Compose the `config.model` ModelRef the backend expects from the form fields.
 *
 * Always returns the structured object (never a bare string): the picker always produces a
 * ModelRef. The `connection` is emitted only when it carries non-default info (a `self_managed`
 * mode, or a slug); a slug rides along in EITHER mode — under `agenta` it names a stored key, under
 * `self_managed` it names a stored subscription sign-in. Extra keys on the prior object (e.g.
 * `extras`) ride through.
 */
export function composeModelValue({
    modelId,
    provider,
    mode,
    slug,
    namespace,
    scope,
    existing,
}: ComposeModelValueArgs): Record<string, unknown> {
    const id = modelId ?? ""
    const hasProvider = Boolean(provider)

    // Extra keys (extras, deployment, ...) the form does not edit but must not drop.
    const extras: Record<string, unknown> = {}
    if (isModelRefObject(existing)) {
        for (const [key, val] of Object.entries(existing)) {
            if (!FORM_MANAGED_KEYS.has(key)) extras[key] = val
        }
    }

    const result: Record<string, unknown> = {...extras, model: id}
    if (hasProvider) result.provider = provider

    const isDefaultConnection = mode === "agenta" && !slug
    if (!isDefaultConnection) {
        result.connection = explicitAgentConnection({mode, slug, namespace, scope})
    }

    return result
}

// ---------------------------------------------------------------------------
// Harness capability gating (fed from `/inspect` meta.harness_capabilities).
//
// The helpers read the passed-in capability map (keyed by harness type) instead of a static FE
// copy. A harness with no entry — or a missing map (older agents / standalone) — is permissive.
// ---------------------------------------------------------------------------

const ALL_MODES: ConnectionMode[] = ["agenta", "self_managed"]

function capsFor(
    capabilities: HarnessCapabilitiesMap | null | undefined,
    harness: string | null | undefined,
): HarnessCapabilities | null {
    if (!capabilities || !harness) return null
    return capabilities[harness] ?? null
}

/** External MCP authoring is available only when the selected harness publishes it. */
export function harnessSupportsUserMcp(
    capabilities: HarnessCapabilitiesMap | null | undefined,
    harness: string | null | undefined,
): boolean {
    return Boolean(capsFor(capabilities, harness)?.mcp?.user_servers)
}

/**
 * The provider families the harness can reach. A missing harness/capability is permissive
 * (returns `["*"]`, so the form shows a free-text provider field).
 */
export function allowedProviders(
    capabilities: HarnessCapabilitiesMap | null | undefined,
    harness: string | null | undefined,
): string[] {
    const entry = capsFor(capabilities, harness)
    return entry?.providers?.length ? entry.providers : ["*"]
}

/**
 * The deployment surfaces the harness can consume (`direct` / `custom` / `bedrock` / `vertex_ai` /
 * ...). A custom_provider connection's kind is a DEPLOYMENT, not a provider family, so it is gated
 * against this list — not `allowedProviders`. A missing harness/capability is permissive (`["*"]`).
 */
export function allowedDeployments(
    capabilities: HarnessCapabilitiesMap | null | undefined,
    harness: string | null | undefined,
): string[] {
    const entry = capsFor(capabilities, harness)
    return entry?.deployments?.length ? entry.deployments : ["*"]
}

/**
 * The connection modes the harness supports. A missing harness/capability is permissive (returns
 * both modes).
 */
export function allowedConnectionModes(
    capabilities: HarnessCapabilitiesMap | null | undefined,
    harness: string | null | undefined,
): ConnectionMode[] {
    const entry = capsFor(capabilities, harness)
    if (!entry?.connection_modes?.length) return ALL_MODES
    return entry.connection_modes.filter(
        (m): m is ConnectionMode => m === "agenta" || m === "self_managed",
    )
}

/**
 * Whether the harness can reach the provider. A `"*"` entry matches any provider; otherwise the
 * match is case-insensitive on the provider family. A missing harness/capability is permissive.
 */
export function harnessAllowsProvider(
    capabilities: HarnessCapabilitiesMap | null | undefined,
    harness: string | null | undefined,
    provider: string,
): boolean {
    const providers = allowedProviders(capabilities, harness)
    if (providers.includes("*")) return true
    return providers.some((p) => p.toLowerCase() === provider.toLowerCase())
}

/**
 * How the selected harness names a model: `"provider/id"` (Pi — value is the catalog id, provider
 * is derived from the group) or `"alias"` (Claude — value is the bare alias, provider is the
 * group). Defaults to `"provider/id"` when unknown.
 */
export function modelSelectionMode(
    capabilities: HarnessCapabilitiesMap | null | undefined,
    harness: string | null | undefined,
): string {
    return capsFor(capabilities, harness)?.model_selection ?? "provider/id"
}

// ---------------------------------------------------------------------------
// Harness-filtered, unified model picker (provider + model in one control).
// ---------------------------------------------------------------------------

/** A grouped model option group, the shape SelectLLMProviderBase / GroupedChoiceControl expect. */
export interface ModelOptionGroup {
    label: string
    options: {label: string; value: string; metadata?: Record<string, unknown>}[]
}

/** Optional per-model pricing metadata keyed `{provider: {modelId: {input, output}}}`. */
export type ModelMetadataMap = Record<string, Record<string, Record<string, unknown>>>

function titleizeProvider(provider: string): string {
    return provider.charAt(0).toUpperCase() + provider.slice(1).replace(/_/g, " ")
}

/**
 * The picker option metadata a catalog entry contributes: pricing (as `{input, output}`, the shape
 * `SelectLLMProviderBase`'s cost tooltip reads) plus the curated `description`/`name`/`ratings` for
 * the tooltip. Undefined when the entry carries nothing worth a tooltip.
 */
function catalogOptionMetadata(entry: ModelCatalogEntry): Record<string, unknown> | undefined {
    const meta: Record<string, unknown> = {}
    if (entry.pricing) {
        if (entry.pricing.input_per_mtok != null) meta.input = entry.pricing.input_per_mtok
        if (entry.pricing.output_per_mtok != null) meta.output = entry.pricing.output_per_mtok
    }
    if (entry.description) meta.description = entry.description
    if (entry.name) meta.name = entry.name
    if (entry.ratings) meta.ratings = entry.ratings
    return Object.keys(meta).length ? meta : undefined
}

/**
 * Build the grouped model options for the harness. Prefers the curated `model_catalog` when the
 * backend publishes it (clean labels + description/pricing tooltip), grouping by `entry.provider`
 * and mapping each entry to `{label: entry.label ?? entry.name ?? entry.id, value: entry.id}`. Falls
 * back to the ids-only `models` map (provider -> ids/aliases) on an older backend, where pricing can
 * still ride along from the passed-in `metadata`. Each option's `value` is the model id/alias and
 * its group label is the provider — so selecting an option yields both the model and its provider.
 * Returns `[]` when the harness publishes neither (the caller then falls back to the schema catalog).
 */
export function buildModelOptionGroups(
    capabilities: HarnessCapabilitiesMap | null | undefined,
    harness: string | null | undefined,
    metadata?: ModelMetadataMap | null,
): ModelOptionGroup[] {
    const caps = capsFor(capabilities, harness)

    const catalog = caps?.model_catalog
    if (catalog && catalog.length) {
        // Group by provider, preserving first-seen provider order.
        const order: string[] = []
        const byProvider = new Map<string, ModelOptionGroup>()
        for (const entry of catalog) {
            if (!entry?.id) continue
            let group = byProvider.get(entry.provider)
            if (!group) {
                group = {label: titleizeProvider(entry.provider), options: []}
                byProvider.set(entry.provider, group)
                order.push(entry.provider)
            }
            group.options.push({
                label: entry.label ?? entry.name ?? entry.id,
                value: entry.id,
                metadata: catalogOptionMetadata(entry),
            })
        }
        return order.map((p) => byProvider.get(p)!).filter((g) => g.options.length > 0)
    }

    const models = caps?.models
    if (!models) return []
    return Object.entries(models)
        .filter(([, ids]) => Array.isArray(ids) && ids.length > 0)
        .map(([provider, ids]) => ({
            label: titleizeProvider(provider),
            options: ids.map((id) => ({
                label: id,
                value: id,
                metadata: metadata?.[provider]?.[id],
            })),
        }))
}

/**
 * The catalog's display label for a picked model id (`label`, then `name`). Null when the catalog
 * has neither, so a caller can try the schema's own title before falling back to the raw id; the
 * picker has no schema to consult, which is why it ends at `id` instead.
 *
 * Matched on the BARE spelling, not the literal id: harnesses prefix the family differently (Pi
 * publishes `openai/gpt-5.6-luna`) while the config stores the bare id, so an exact compare missed
 * and the pill fell back to the raw id — "Pi · gpt-5.6-luna" where the catalog says "Luna". Each
 * entry normalizes against ITS OWN provider, which is the same rule `curatedModelName` applies on
 * the completion side.
 */
function catalogEntry(
    capabilities: HarnessCapabilitiesMap | null | undefined,
    harness: string | null | undefined,
    modelId: string | null | undefined,
): ModelCatalogEntry | null {
    if (!modelId) return null
    const catalog = capsFor(capabilities, harness)?.model_catalog
    if (!catalog) return null

    const matches = (entry: ModelCatalogEntry): boolean => {
        if (entry.id === modelId) return true
        if (!entry.id || !entry.provider) return false
        return (
            bareModelId(entry.id, entry.provider).toLowerCase() ===
            bareModelId(modelId, entry.provider).toLowerCase()
        )
    }

    // An exact hit wins over a normalized one, so a catalog that lists both spellings is not
    // decided by array order.
    return catalog.find((entry) => entry.id === modelId) ?? catalog.find(matches) ?? null
}

export function modelLabel(
    capabilities: HarnessCapabilitiesMap | null | undefined,
    harness: string | null | undefined,
    modelId: string | null | undefined,
): string | null {
    const hit = catalogEntry(capabilities, harness, modelId)
    return hit?.label ?? hit?.name ?? null
}

/** The catalog's short and full summaries of a model; with no curated tagline, one from its facts. */
export function modelSummary(
    capabilities: HarnessCapabilitiesMap | null | undefined,
    harness: string | null | undefined,
    modelId: string | null | undefined,
): {tagline: string | null; description: string | null} {
    if (!modelId) return {tagline: null, description: null}
    const bare = bareConnectionModelId(modelId)
    const hit =
        catalogEntry(capabilities, harness, modelId) ??
        (bare === modelId ? null : catalogEntry(capabilities, harness, bare))
    if (!hit) return {tagline: null, description: null}
    return {tagline: hit.tagline || taglineFromFacts(hit), description: hit.description || null}
}

/**
 * The model's own id inside a connection model key.
 *
 * A credential-set connection stores its models as `model_keys`, spelled
 * `<connection>/<deployment>/<id>` — and the id can itself carry the deployment's own prefix
 * ("Agenta/custom/vertex_ai/gemini-3.6-flash"). None of that namespace is the model's name, so it
 * is dropped for display. Anything that is not a model key comes back untouched, which is why the
 * second segment must name a deployment before this strips anything: a plain provider-prefixed id
 * ("anthropic/claude-opus-4-7") is two segments and never matches.
 *
 * Display only. The stored config keeps the full key — that is what the resolver matches on.
 */
export function bareConnectionModelId(modelId: string): string {
    const parts = modelId.split("/")
    if (parts.length < 3 || !isDeploymentProviderKind(parts[1])) return modelId
    return parts[parts.length - 1]
}

/**
 * What to CALL a model in the UI: the catalog's curated name when it knows the id, else the id
 * itself. Never null — every surface that shows a model needs something to print.
 *
 * A connection model key is looked up twice, on the stored spelling and on its bare id, so a
 * provisioned connection's model reads "Gemini 3.6 Flash" rather than the whole key. No
 * prettifier: an id the catalog does not curate is shown exactly as it is stored, because a
 * guessed capitalization is worse than the real string.
 */
export function modelDisplayName(
    capabilities: HarnessCapabilitiesMap | null | undefined,
    harness: string | null | undefined,
    modelId: string | null | undefined,
): string {
    if (!modelId) return ""
    const bare = bareConnectionModelId(modelId)
    return (
        modelLabel(capabilities, harness, modelId) ??
        modelLabel(capabilities, harness, bare) ??
        bare
    )
}

/**
 * The provider family that owns a picked model id, derived from the harness's published models
 * (the group the id sits in). Returns null when the id is not in any group (e.g. a stale id under
 * a switched harness). Use this so picking a model sets BOTH provider and model.
 */
export function providerForModel(
    capabilities: HarnessCapabilitiesMap | null | undefined,
    harness: string | null | undefined,
    modelId: string | null | undefined,
): string | null {
    if (!modelId) return null
    const caps = capsFor(capabilities, harness)
    // Prefer the catalog (the source the picker builds from when present); fall back to the ids-only
    // map so a legacy stored id still resolves during the migration.
    const hit = caps?.model_catalog?.find((e) => e.id === modelId)
    if (hit) return hit.provider
    const models = caps?.models
    if (!models) return null
    for (const [provider, ids] of Object.entries(models)) {
        if (Array.isArray(ids) && ids.includes(modelId)) return provider
    }
    return null
}

/**
 * Whether a model id is reachable under the harness (present in any of its published model
 * groups or a reachable custom_provider vault connection). A harness with no published models is
 * permissive (returns true) so the schema-catalog fallback path is not over-cleared. Use to clear
 * an unreachable model on harness switch.
 */
export function harnessAllowsModel(
    capabilities: HarnessCapabilitiesMap | null | undefined,
    harness: string | null | undefined,
    modelId: string | null | undefined,
    customSecrets?: VaultModelSource[] | null | undefined,
    slug?: string | null | undefined,
): boolean {
    if (!modelId) return true

    const caps = capsFor(capabilities, harness)
    const catalog = caps?.model_catalog
    const models = caps?.models
    const hasCatalog = Boolean(catalog && catalog.length)
    const hasModels = Boolean(models && Object.keys(models).length > 0)
    const inHarnessCatalog =
        (hasCatalog && catalog!.some((e) => e.id === modelId)) ||
        (hasModels &&
            Object.values(models!).some((ids) => Array.isArray(ids) && ids.includes(modelId)))

    if (slug) {
        let namesCustomConnection = false
        if (customSecrets?.length) {
            for (const secret of customSecrets) {
                if (vaultSourceSlug(secret) !== slug) continue
                namesCustomConnection = true
                const kind = secret.provider?.toLowerCase() || null
                const secretModels = reachableModelIds(secret)
                if (!secretModels.includes(modelId)) continue
                if (!kind || harnessReachesCustomProviderKind(capabilities, harness, kind))
                    return true
            }
        }
        // A slug naming a CUSTOM connection is the whole answer: that connection's models are the
        // only ones it reaches. A slug naming none is a STANDARD connection — every pick persists
        // one now — so the harness's own catalog decides. Deliberately NOT the other connections'
        // models: a slug that resolves to nothing must not borrow another connection's model.
        return namesCustomConnection ? false : inHarnessCatalog || (!hasCatalog && !hasModels)
    }

    if (inHarnessCatalog) return true

    if (customSecrets?.length) {
        for (const secret of customSecrets) {
            const kind = secret.provider?.toLowerCase() || null
            const secretModels = reachableModelIds(secret)
            if (!secretModels.includes(modelId)) continue
            if (!kind || harnessReachesCustomProviderKind(capabilities, harness, kind)) return true
        }
    }

    // A harness with no published models at all is permissive (don't over-clear the schema-catalog
    // fallback path).
    if (!hasCatalog && !hasModels) return true
    return false
}

// ---------------------------------------------------------------------------
// Vault-hosted model options (Agenta-managed): a custom_provider connection's own models,
// contributed to the model picker so they're selectable alongside the harness's static catalog.
// Fed by the existing `GET /secrets/` via vaultSecretsQueryAtom (read-only).
// ---------------------------------------------------------------------------

/** A vault custom_provider entry rich enough to contribute model options (its own models). */
export interface VaultModelSource {
    /** The stored slug — the connection's identity. Absent on records that predate it. */
    slug?: string
    /** The connection name; the slug a record without a stored one is still addressed by. */
    name?: string
    /** The provider family (data.kind), e.g. "bedrock". */
    provider?: string
    /** The connection's own model ids (bare slugs). */
    models?: string[]
    /**
     * The connection's `model_keys` — the fully qualified spelling ("<name>/<kind>/<model>") the
     * picker actually persists for a credential-set connection. Distinct from `models`, which
     * holds the bare slugs, so reachability has to accept both or a saved key reads as unavailable.
     */
    modelKeys?: string[]
}

/** The identity the resolver matches this connection on — its stored slug, else its name. */
const vaultSourceSlug = (secret: VaultModelSource): string | null =>
    secret.slug?.trim() || secret.name?.trim() || null

/**
 * Every model id a connection can be addressed by: its bare slugs AND its `model_keys`. The picker
 * persists whichever the connection publishes (a credential-set connection publishes only keys), so
 * a check against `models` alone reads a valid saved config back as unreachable.
 */
const reachableModelIds = (secret: VaultModelSource): string[] =>
    [...(secret.models ?? []), ...(secret.modelKeys ?? [])].filter(Boolean)

/**
 * The model FAMILY a hosted model id encodes, matched against the provider families the capability
 * map knows (union across harnesses — data-driven, no hardcoded vendor list). Deployment-hosted ids
 * carry the vendor structurally: bedrock `[region.]vendor.model` ("eu.anthropic.claude-haiku-4-5"),
 * gateway ids `vendor/model`. Returns null when the id encodes no known family.
 */
export function familyFromModelId(
    modelId: string | null | undefined,
    capabilities: HarnessCapabilitiesMap | null | undefined,
): string | null {
    if (!modelId) return null
    const families = new Set<string>()
    for (const caps of Object.values(capabilities ?? {})) {
        for (const provider of caps?.providers ?? []) families.add(provider.toLowerCase())
    }
    if (!families.size) return null
    for (const token of modelId.toLowerCase().split(/[./]/)) {
        if (families.has(token)) return token
    }
    return null
}

/**
 * The one provider family a harness reaches, or null when it reaches none or several.
 *
 * A deployment surface (bedrock/azure/vertex_ai) hosts many vendors, so its connection kind names
 * no family — but a harness that reaches exactly ONE family leaves nothing to guess: a Claude-Code
 * model on a Bedrock connection is `anthropic`, because that is the only family Claude Code reaches
 * at all. This mirrors the server's own pair rule (`harness_allows_pair`), which accepts
 * claude+anthropic+bedrock and rejects every other family on that harness.
 */
export function soleHarnessProviderFamily(
    capabilities: HarnessCapabilitiesMap | null | undefined,
    harness: string | null | undefined,
): string | null {
    const providers = capsFor(capabilities, harness)?.providers ?? []
    return providers.length === 1 ? providers[0] : null
}

/**
 * The provider FAMILY to persist for a vault-hosted model pick (a picker option carrying a
 * `connectionSlug`, per `vaultModelGroups`). Resolution order:
 *
 * 0. NONE for an OpenAI-compatible (`custom`) connection — see below;
 * 1. the family the model id itself encodes (`familyFromModelId` — deployment-hosted ids like
 *    "eu.anthropic.claude-haiku-4-5" carry it structurally);
 * 2. the connection's own kind, but ONLY when that IS already a plain family — a deployment kind
 *    (bedrock/azure/...) is a hosting mechanism and never a valid `llm.provider`;
 * 3. the sole family the driving harness reaches (`soleHarnessProviderFamily`), which is what
 *    resolves a deployment-hosted id that names only the model ("claude-3-sonnet-...-v1:0" on a
 *    Bedrock connection under Claude Code).
 *
 * Null when none of them resolves a family. The caller must then write NO provider: inheriting the
 * previously selected model's family would persist a connection whose provider contradicts it, and
 * the server validates the pair (`harness_allows_pair`) and fails the run.
 *
 * A `custom` connection resolves to null on purpose. Its models are stored as `model_keys`, whose
 * spelling already names the connection (`<name>/custom/<model>`), and the resolver matches them
 * against `ModelRef.to_model_string()` — which a written `provider` turns into `<provider>/<key>`,
 * missing every key and routing the raw id to the endpoint. The resolver then supplies the family
 * itself (`_ConnectionCandidate.resolved_provider` normalizes a provider-less custom connection to
 * `openai`), so omitting it is both required and lossless.
 */
export function vaultPickedProviderFamily(
    modelId: string | null | undefined,
    metadataProvider: string | null | undefined,
    capabilities: HarnessCapabilitiesMap | null | undefined,
    harness?: string | null,
): string | null {
    if (metadataProvider?.toLowerCase() === OPENAI_COMPATIBLE_KIND) return null
    const family = familyFromModelId(modelId, capabilities)
    if (family) return family
    if (metadataProvider && !isDeploymentProviderKind(metadataProvider)) return metadataProvider
    return soleHarnessProviderFamily(capabilities, harness)
}

// A custom_provider secret's `kind` (its `provider` field) is one of two flavors: a DEPLOYMENT
// surface (azure/bedrock/vertex_ai/custom/sagemaker — a hosting mechanism, gated against what the
// harness can *consume*) or a plain PROVIDER FAMILY (openai/anthropic/gemini/... — the "custom"
// provider is really a second, differently-configured connection for a standard family, gated
// against what the harness can *reach*). `CustomProviderForm` lets a connection be created under
// either flavor (its provider Select offers both azure/bedrock/vertex_ai/custom AND every standard
// provider), so both must be recognized here or one flavor's connections silently vanish.
const DEPLOYMENT_KINDS = new Set(["direct", "custom", "azure", "bedrock", "vertex_ai", "sagemaker"])

// The `custom` deployment kind is the "OpenAI-compatible endpoint": its models are bare ids that
// encode no vendor, and the v1 runner speaks the OpenAI Chat Completions dialect. So it resolves to
// the `openai` provider family — used both to default a provider-less pick and to gate visibility
// (a harness must reach openai, not just consume the `custom` deployment).
const OPENAI_COMPATIBLE_KIND = "custom"
const OPENAI_COMPATIBLE_DEFAULT_FAMILY = "openai"

/**
 * Whether a custom_provider `kind` names a DEPLOYMENT surface (a hosting mechanism, not itself a
 * model family — e.g. "bedrock" hosts many families) rather than a plain provider family (e.g.
 * "openai", where the kind IS the family). Shared by the two places that need the same two-flavor
 * split: `harnessReachesCustomProviderKind` below and the vault-pick provider fallback in
 * `useModelHarness` (a deployment kind is never a valid `llm.provider` value).
 */
export function isDeploymentProviderKind(kind: string | null | undefined): boolean {
    return !!kind && DEPLOYMENT_KINDS.has(kind.toLowerCase())
}

/**
 * Whether the harness can reach a custom_provider connection's kind — as a consumable deployment
 * surface when the kind names one, otherwise as a plain provider family.
 */
function harnessReachesCustomProviderKind(
    capabilities: HarnessCapabilitiesMap | null | undefined,
    harness: string | null | undefined,
    kind: string,
): boolean {
    if (isDeploymentProviderKind(kind)) {
        const consumable = allowedDeployments(capabilities, harness)
        const deploymentOk =
            consumable.includes("*") || consumable.some((d) => d.toLowerCase() === kind)
        if (!deploymentOk) return false
        // An OpenAI-compatible (`custom`) deployment resolves to the openai provider family, so the
        // harness must ALSO reach openai — otherwise a Claude-only-Anthropic harness that consumes
        // `custom` would still be offered an OpenAI-compatible connection it cannot run.
        if (kind === OPENAI_COMPATIBLE_KIND)
            return harnessAllowsProvider(capabilities, harness, OPENAI_COMPATIBLE_DEFAULT_FAMILY)
        return true
    }
    const providers = allowedProviders(capabilities, harness)
    return providers.includes("*") || providers.some((p) => p.toLowerCase() === kind)
}

/**
 * Grouped model options contributed by the vault's custom_provider connections, so a connection's
 * own models (e.g. a Bedrock connection's `eu.anthropic.claude-haiku-4-5`, or a second named
 * `openai`-kind connection's own models) are selectable in the model picker — not just the
 * harness's static catalog. Filtered to connections whose kind the harness can reach (see
 * `harnessReachesCustomProviderKind`); each group carries its connection slug in option metadata so
 * picking a model can reunite it with its agenta-managed credential. Skips connections with no
 * models.
 */
export function vaultModelGroups(
    secrets: VaultModelSource[] | null | undefined,
    capabilities: HarnessCapabilitiesMap | null | undefined,
    harness: string | null | undefined,
): ModelOptionGroup[] {
    if (!secrets?.length) return []

    const groups: ModelOptionGroup[] = []
    for (const secret of secrets) {
        const slug = vaultSourceSlug(secret)
        const kind = secret.provider?.toLowerCase() || null
        // The LLM gateway serves agents only Claude inference profiles on Bedrock; the list
        // also holds the models a classic prompt calls.
        const models = (secret.models ?? []).filter(
            (id) => !!id && (kind !== "bedrock" || isBedrockClaudeProfile(id)),
        )
        if (!slug || !models.length) continue
        if (kind && !harnessReachesCustomProviderKind(capabilities, harness, kind)) continue
        groups.push({
            label: secret.name?.trim() || slug,
            options: models.map((id) => ({
                label: id,
                value: id,
                metadata: {connectionSlug: slug, provider: secret.provider},
            })),
        })
    }
    return groups
}
