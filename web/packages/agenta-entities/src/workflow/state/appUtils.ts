/**
 * App Utilities for Workflow Store
 *
 * Convenience atoms for application-type workflows.
 * Apps are workflows with `flags.is_application === true`.
 *
 * Provides:
 * - App template definitions query (chat / completion / custom catalog)
 * - Ephemeral app factory (local-* entity from a template, used by the
 *   new app-create drawer flow that mirrors evaluator-create)
 *
 * @packageDocumentation
 */

import {getEnabledSandboxProviders, isToolsEnabled} from "@agenta/shared/api"
import {catalogPersister} from "@agenta/shared/api/persist"
import {projectIdAtom, sessionAtom, userAtom} from "@agenta/shared/state"
import type {QueryKey} from "@tanstack/react-query"
import {atom, getDefaultStore} from "jotai"
import {atomWithQuery} from "jotai-tanstack-query"

import {syncPromptInputKeysInParameters} from "../../runnable/utils"
import {resolveAgentModelSelection} from "../../secret/core"
import {subscriptionPairModelsAtom} from "../../secret/state"
import {generateLocalId} from "../../shared"
import type {WorkflowCatalogTemplate, WorkflowCatalogTemplatesResponse} from "../api"
import {fetchWorkflowCatalogTemplates, inspectWorkflow} from "../api"
import type {Workflow} from "../core"
import {buildWorkflowUri, parseWorkflowKeyFromUri} from "../core"

import {
    applyAgentModelSelection,
    agentCreationPrefsAtom,
    ensureEnabledSandbox,
    selectionFromAgentCreationPrefs,
} from "./agentCreationPrefs"
import {
    reportAgentCreationFailure,
    type AgentCreationFailureDetails,
} from "./agentCreationTelemetry"
import {loadAgentModelCandidates} from "./agentModelCandidates"
import {ensureDefaultToolConnections, withDefaultAgentTools} from "./defaultAgentTools"
import {buildServiceUrlFromUri} from "./helpers"
import {workflowLocalServerDataAtomFamily} from "./store"

// ============================================================================
// TEMPLATES QUERY
// ============================================================================

/**
 * Query atom for application template definitions (chat, completion, custom).
 * Templates are static data (built-in app types), cached for 5 minutes.
 */
export const appTemplatesQueryAtom = atomWithQuery<WorkflowCatalogTemplatesResponse>((get) => {
    const projectId = get(projectIdAtom)
    return {
        queryKey: ["appTemplates", projectId],
        queryFn: async (): Promise<WorkflowCatalogTemplatesResponse> => {
            if (!projectId) return {count: 0, templates: []}
            return fetchWorkflowCatalogTemplates({isApplication: true})
        },
        enabled: get(sessionAtom) && !!projectId,
        staleTime: 5 * 60_000,
        refetchOnWindowFocus: false,
        persister: catalogPersister.persisterFn<WorkflowCatalogTemplatesResponse, QueryKey>,
    }
})

/**
 * Derived atom for the application templates data array.
 */
export const appTemplatesDataAtom = atom<WorkflowCatalogTemplate[]>((get) => {
    const query = get(appTemplatesQueryAtom)
    return query.data?.templates ?? []
})

// ============================================================================
// EPHEMERAL APP FACTORY
// ============================================================================

/**
 * App types supported by the drawer flow. "custom" routes through the
 * existing CustomWorkflowModal and does NOT use this factory.
 */
export type AppType = "chat" | "completion" | "agent"

export interface CreateEphemeralAppFromTemplateParams {
    type: AppType
    defaultName?: string
    /** Optional abort signal — superseded by a newer click cancels the inflight call */
    signal?: AbortSignal
    /**
     * Return as soon as the entity is seeded from catalog schemas (its flags → workflow type resolve
     * immediately, with no network wait), and refine the schemas via `inspectWorkflow` in the
     * BACKGROUND instead of awaiting it. Lets an onboarding UI render at once instead of after the
     * inspect round-trip. @default false — await inspect, seed once, return null if the signal aborts.
     */
    deferInspect?: boolean
    /** The folder the app is created in. The create sends it as `folder_id`. */
    folderId?: string | null
}

const capitalize = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s)
const USER_HYDRATION_TIMEOUT_MS = 10_000

/**
 * Match a template to the requested app type. The catalog returns templates
 * with `data.uri` like `agenta:builtin:chat:v0` (provider:kind:key:version).
 * We extract the key segment via `parseWorkflowKeyFromUri` and compare
 * against the requested type. Falls back to comparing `t.key` directly
 * (which may be `"chat"`, `"SERVICE:chat"`, or the catalog key).
 */
function matchTemplateForType(
    templates: WorkflowCatalogTemplate[],
    type: AppType,
): WorkflowCatalogTemplate | null {
    const lowerType = type.toLowerCase()
    return (
        templates.find((t) => {
            const uriKey = parseWorkflowKeyFromUri(t.data?.uri)?.toLowerCase() ?? null
            if (uriKey === lowerType) return true
            const rawKey = t.key?.toLowerCase() ?? ""
            // Strip a `service:` prefix if present (e.g. `SERVICE:chat` → `chat`).
            const normalizedKey = rawKey.startsWith("service:") ? rawKey.slice(8) : rawKey
            return normalizedKey === lowerType
        }) ?? null
    )
}

/** Wait for auth hydration instead of turning a pending user into a terminal creation failure. */
async function waitForAgentCreationUserId(signal?: AbortSignal): Promise<string | null> {
    const store = getDefaultStore()
    const current = store.get(userAtom)?.id
    if (current) return current
    if (signal?.aborted) return null

    return new Promise((resolve) => {
        let unsubscribe: () => void = () => undefined
        let timeout: ReturnType<typeof setTimeout> | undefined
        const finish = (userId: string | null) => {
            unsubscribe()
            if (timeout) clearTimeout(timeout)
            signal?.removeEventListener("abort", onAbort)
            resolve(userId)
        }
        const onAbort = () => finish(null)
        unsubscribe = store.sub(userAtom, () => {
            const userId = store.get(userAtom)?.id
            if (userId) finish(userId)
        })
        signal?.addEventListener("abort", onAbort, {once: true})
        // Close the subscribe/read race if hydration landed between the first read and `sub`.
        const hydrated = store.get(userAtom)?.id
        if (hydrated) finish(hydrated)
        else timeout = setTimeout(() => finish(null), USER_HYDRATION_TIMEOUT_MS)
    })
}

/**
 * Create a local-only application workflow entity from a built-in catalog
 * template (chat or completion). Mirrors `createEvaluatorFromTemplate` —
 * fetches the parameter schema via the inspect endpoint, merges with template
 * defaults, and stores the entity in the local atom family.
 *
 * The returned `local-*` ID is immediately usable via `workflowEntityAtomFamily(id)`.
 * On commit (via `createWorkflowFromEphemeralAtom`), the ephemeral is promoted
 * to a real app + variant + v1 in one server call — flags flow transitively
 * (`flags.is_application: true` is set here, read at commit time).
 *
 * Pure entity-lifecycle function — no UI/router dependencies.
 *
 * @returns The local entity ID, or null if the template was not found,
 *          the project is not set, or the call was aborted via the signal.
 */
export async function createEphemeralAppFromTemplate({
    type,
    defaultName,
    signal,
    deferInspect = false,
    folderId = null,
}: CreateEphemeralAppFromTemplateParams): Promise<string | null> {
    const startedAt = Date.now()
    const store = getDefaultStore()
    const projectId = store.get(projectIdAtom)

    // Every exit below hands the caller the same generic sentence, so record which one it was.
    const fail = (details: AgentCreationFailureDetails): null => {
        reportAgentCreationFailure({
            ...details,
            type,
            elapsed_ms: Date.now() - startedAt,
            ...(projectId ? {project_id: projectId} : {}),
        })
        return null
    }

    if (signal?.aborted) return fail({reason: "aborted", stage: "entry"})

    if (!projectId) return fail({reason: "no_project"})

    // Read cached templates first (fast path — atom may already be populated
    // by a mounted dropdown). Fall back to a direct fetch if empty.
    let templates = store.get(appTemplatesDataAtom)
    if (templates.length === 0) {
        try {
            const response = await fetchWorkflowCatalogTemplates({isApplication: true})
            if (signal?.aborted) return fail({reason: "aborted", stage: "templates_fetch"})
            templates = response.templates ?? []
        } catch {
            return fail({reason: "templates_fetch_failed"})
        }
    }

    const template = matchTemplateForType(templates, type)
    if (!template) return fail({reason: "no_template"})

    if (signal?.aborted) return fail({reason: "aborted", stage: "template_match"})

    // Fall back to building the URI from the requested `type` (e.g. "chat",
    // "completion") rather than `template.key`. The catalog can return keys
    // like `SERVICE:chat` (matched via `matchTemplateForType`) which would
    // produce an invalid builtin URI when fed straight into `buildWorkflowUri`.
    const uri = template.data?.uri ?? buildWorkflowUri(type)
    const localId = generateLocalId("local")
    const resolvedName = defaultName ?? `${capitalize(type)}`

    const catalogSchemas = template.data?.schemas as
        | Record<string, Record<string, unknown> | null | undefined>
        | undefined
    let schemas: {
        inputs?: Record<string, unknown> | null
        outputs?: Record<string, unknown> | null
        parameters?: Record<string, unknown> | null
    } = {
        inputs: (catalogSchemas?.inputs as Record<string, unknown> | undefined) ?? null,
        outputs: (catalogSchemas?.outputs as Record<string, unknown> | undefined) ?? null,
        parameters: (catalogSchemas?.parameters as Record<string, unknown> | undefined) ?? null,
    }

    const rawParameters: Record<string, unknown> = {
        ...((template.data?.parameters as Record<string, unknown> | undefined) ?? {}),
    }
    let parameters =
        (syncPromptInputKeysInParameters(rawParameters) as Record<string, unknown> | undefined) ??
        rawParameters

    // Both agent-create paths (home composer + onboarding) use this resolver. The static v0 template
    // route is only a replaceable placeholder: complete last-used, managed, and deterministic-first
    // candidates take precedence in that order.
    if (type === "agent") {
        const userId = await waitForAgentCreationUserId(signal)
        if (signal?.aborted) return fail({reason: "aborted", stage: "user_wait"})
        if (!userId) return fail({reason: "user_timeout"})
        const agentConfig =
            parameters.agent &&
            typeof parameters.agent === "object" &&
            !Array.isArray(parameters.agent)
                ? (parameters.agent as Record<string, unknown>)
                : {}
        const [candidateState, defaultConnections] = await Promise.all([
            loadAgentModelCandidates({
                projectId,
                userId,
                pairModelSelection: store.get(subscriptionPairModelsAtom),
            }),
            // Best effort: a failed or slow connect leaves the agent without these tools.
            isToolsEnabled() ? ensureDefaultToolConnections(projectId) : [],
        ])
        if (signal?.aborted) return fail({reason: "aborted", stage: "candidate_load"})
        if (candidateState.status !== "ready")
            return fail({
                reason: "sources_not_ready",
                candidate_count: candidateState.candidates.length,
                ...candidateState.sources,
            })
        const selected = resolveAgentModelSelection({
            candidates: candidateState.candidates,
            last: selectionFromAgentCreationPrefs(store.get(agentCreationPrefsAtom)),
        })
        const resolvedAgent = selected
            ? applyAgentModelSelection(agentConfig, selected)
            : agentConfig
        // Seed a deployment-valid sandbox before commit so a daytona-only deployment doesn't
        // commit an unrunnable `local` default and then show a phantom Advanced draft on open.
        parameters = {
            ...parameters,
            agent: withDefaultAgentTools(
                ensureEnabledSandbox(resolvedAgent, getEnabledSandboxProviders()),
                defaultConnections,
            ),
        }
    }

    // Build the seedable workflow for a given schema set. Flags are synchronous (no network), so
    // seeding early lets the workflow type resolve (`workflowType`) before inspect returns.
    const buildWorkflow = (resolvedSchemas: typeof schemas): Workflow =>
        ({
            id: localId,
            name: resolvedName,
            slug: null,
            version: null,
            flags: {
                is_managed: false,
                is_custom: false,
                // Handler-key flag; must be false for agents (key "agent"), else workflowType() types it "llm".
                is_llm: type !== "agent",
                is_hook: false,
                is_code: false,
                is_match: false,
                is_feedback: false,
                is_agent: type === "agent",
                is_skill: false,
                // Agent takes messages-in / returns a final message, so it runs in
                // chat mode like `chat` (backend infers is_chat from messages-in too).
                is_chat: type === "chat" || type === "agent",
                has_url: false,
                has_script: false,
                has_handler: false,
                is_static: false,
                is_application: true,
                is_evaluator: false,
                is_snippet: false,
                is_base: false,
            },
            data: {
                uri,
                parameters,
                schemas: resolvedSchemas,
            },
            meta: {
                __ephemeral: true,
                templateKey: template.key,
                defaultName: resolvedName,
                ...(folderId ? {folderId} : {}),
            },
        }) as Workflow

    // `deferInspect` (opt-in): seed immediately from catalog schemas — flags (→ workflow type) resolve
    // at once so the UI can render without waiting on the inspect round-trip — then refine schemas via
    // inspect in the BACKGROUND. Used by playground-native onboarding (pre-commit surface = templates +
    // a static composer, which don't need inspect schemas). Every other caller keeps the behavior below.
    if (deferInspect) {
        store.set(workflowLocalServerDataAtomFamily(localId), buildWorkflow(schemas))
        void (async () => {
            try {
                const serviceUrl = buildServiceUrlFromUri(uri)
                const inspectData = await inspectWorkflow(uri, projectId, serviceUrl)
                if (signal?.aborted) return
                const inspectSchemas = inspectData?.revision?.data?.schemas
                if (inspectSchemas) {
                    store.set(
                        workflowLocalServerDataAtomFamily(localId),
                        buildWorkflow({
                            inputs: inspectSchemas.inputs ?? schemas.inputs,
                            outputs: inspectSchemas.outputs ?? schemas.outputs,
                            parameters: inspectSchemas.parameters ?? schemas.parameters,
                        }),
                    )
                }
            } catch {
                // Inspect failed — keep the catalog schemas already seeded.
            }
        })()
        return localId
    }

    // Default (unchanged): resolve schemas from inspect first (best-effort), then seed once — and return
    // null if the signal aborts before seeding.
    try {
        const serviceUrl = buildServiceUrlFromUri(uri)
        const inspectData = await inspectWorkflow(uri, projectId, serviceUrl)
        if (signal?.aborted) return fail({reason: "aborted", stage: "inspect"})
        const inspectSchemas = inspectData?.revision?.data?.schemas
        if (inspectSchemas) {
            schemas = {
                inputs: inspectSchemas.inputs ?? schemas.inputs,
                outputs: inspectSchemas.outputs ?? schemas.outputs,
                parameters: inspectSchemas.parameters ?? schemas.parameters,
            }
        }
    } catch {
        // Inspect failed — proceed with catalog schemas (or empty).
    }

    if (signal?.aborted) return fail({reason: "aborted", stage: "before_seed"})

    store.set(workflowLocalServerDataAtomFamily(localId), buildWorkflow(schemas))

    return localId
}
