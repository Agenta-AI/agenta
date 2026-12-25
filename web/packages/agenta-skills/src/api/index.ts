/**
 * Skills API — the dedicated `/skills/*` endpoints (WP-A2/A3), through the Fern-generated
 * client (`getSkillsClient()`). Zod validation stays at the boundary: Fern's compile-time
 * types under-declare backend extra="allow" fields, so the local schemas remain the
 * independent drift check. Workflow-level writes (create/commit/roster) still ride the
 * entities layer, whose own Fern migration is tracked separately.
 */
import {safeParseWithLogging} from "@agenta/entities/shared"
import {retrieveWorkflowRevision} from "@agenta/entities/workflow"
import {getSkillsClient} from "@agenta/sdk/resources"
import {SINGLE_ATTEMPT} from "@agenta/shared/utils"

import {
    skillsQueryResponseSchema,
    skillSourceImportResponseSchema,
    skillSourceScanResponseSchema,
    skillReferencedByResponseSchema,
    updateApplyResponseSchema,
    updateCheckResponseSchema,
    type SkillsQueryResponse,
    type SkillSourceImportResponse,
    type SkillSourceScanResponse,
    type SkillReferencedByResponse,
    type SkillsWindowing,
    type UpdateApplyResponse,
    type UpdateCheckResponse,
} from "../core/schema"

export interface QuerySkillsParams {
    projectId: string
    search?: string
    includeArchived?: boolean
    windowing?: SkillsWindowing
}

/** `POST /skills/query` — head-revision registry listing plus the builtin block. */
export async function querySkills({
    projectId,
    search,
    includeArchived,
    windowing,
}: QuerySkillsParams): Promise<SkillsQueryResponse> {
    if (!projectId) {
        return {count: 0, skills: [], builtin: []}
    }

    const data = await getSkillsClient().queryRegistrySkills(
        {
            ...(search ? {search} : {}),
            ...(includeArchived !== undefined ? {include_archived: includeArchived} : {}),
            // Fern narrows `order` to an enum the lenient local windowing type doesn't share.
            ...(windowing ? {windowing: windowing as never} : {}),
        },
        {queryParams: {project_id: projectId}, ...SINGLE_ATTEMPT},
    )

    return (
        safeParseWithLogging(skillsQueryResponseSchema, data, "[querySkills]") ?? {
            count: 0,
            skills: [],
            builtin: [],
        }
    )
}

export interface QuerySkillReferencedByParams {
    projectId: string
    workflowId?: string
    workflowSlug?: string
}

/** `GET /skills/{id}/referenced-by` — the agents referencing this skill, latest vs pinned. */
export async function querySkillReferencedBy({
    projectId,
    workflowId,
}: QuerySkillReferencedByParams): Promise<SkillReferencedByResponse> {
    if (!projectId || !workflowId) {
        return {count: 0, referenced_by: []}
    }

    const data = await getSkillsClient().listSkillReferencedBy(
        {skill_id: workflowId},
        {queryParams: {project_id: projectId}, ...SINGLE_ATTEMPT},
    )

    const parsed = safeParseWithLogging(
        skillReferencedByResponseSchema,
        data,
        "[querySkillReferencedBy]",
    )
    return parsed ?? {count: 0, referenced_by: []}
}

export interface CreateSkillWorkflowParams {
    projectId: string
    /** Validated skill content (skillContentSchema) — becomes `data.parameters.skill`. */
    skill: Record<string, unknown> & {name: string; description: string}
}

/** Creates a registry skill through the /skills facade — the server owns validation,
 * the suffixed slug, and the flag/URI stamping. */
export interface CreatedSkillWorkflow {
    /** The generated (suffixed) workflow slug — what embeds must reference. */
    slug: string
    workflowId?: string
}

export async function createSkillWorkflow({
    projectId,
    skill,
}: CreateSkillWorkflowParams): Promise<CreatedSkillWorkflow> {
    const data = (await getSkillsClient().createSkill(
        {skill},
        {queryParams: {project_id: projectId}, ...SINGLE_ATTEMPT},
    )) as Record<string, unknown>
    return {
        slug: typeof data?.slug === "string" ? data.slug : skill.name,
        workflowId: typeof data?.workflow_id === "string" ? data.workflow_id : undefined,
    }
}

export interface ScanSkillSourceParams {
    projectId: string
    repoUrl: string
    ref?: string
}

/** `POST /skills/sources/scan` — fetch + parse a GitHub repo without importing. Throws on HTTP errors. */
export async function scanSkillSource({
    projectId,
    repoUrl,
    ref,
}: ScanSkillSourceParams): Promise<SkillSourceScanResponse | null> {
    if (!projectId || !repoUrl) return null

    const data = await getSkillsClient().scanSkillSource(
        {repo_url: repoUrl, ...(ref ? {ref} : {})},
        {queryParams: {project_id: projectId}, ...SINGLE_ATTEMPT},
    )

    return safeParseWithLogging(skillSourceScanResponseSchema, data, "[scanSkillSource]")
}

export interface ImportSkillSourceParams {
    projectId: string
    repoUrl: string
    ref?: string
    /** `path_in_repo` values from a prior scan; omitted = every valid candidate. */
    paths?: string[]
}

/** `POST /skills/sources` — import the selected candidates as skill workflows. Throws on HTTP errors. */
export async function importSkillSource({
    projectId,
    repoUrl,
    ref,
    paths,
}: ImportSkillSourceParams): Promise<SkillSourceImportResponse | null> {
    if (!projectId || !repoUrl) return null

    const data = await getSkillsClient().importSkillSource(
        {
            repo_url: repoUrl,
            ...(ref ? {ref} : {}),
            ...(paths ? {paths} : {}),
        },
        {queryParams: {project_id: projectId}, ...SINGLE_ATTEMPT},
    )

    return safeParseWithLogging(skillSourceImportResponseSchema, data, "[importSkillSource]")
}

/** One row of a skill workflow's revision history, as the detail drawer consumes it. */
export interface SkillRevision {
    id: string
    /** Numeric-ish tag without the "v" prefix, e.g. "3". */
    version?: string
    message?: string
    createdAt?: string
    variantId?: string
    /** The stored `data.parameters.skill` payload (snake_case), when the revision has one. */
    skill?: Record<string, unknown>
}

export interface FetchSkillRevisionsParams {
    projectId: string
    workflowId: string
}

/** A skill workflow's revision log, newest first, with each revision's stored content. */
export async function fetchSkillRevisions({
    projectId,
    workflowId,
}: FetchSkillRevisionsParams): Promise<SkillRevision[]> {
    if (!projectId || !workflowId) return []
    const data = (await getSkillsClient().logSkillRevisions(
        {skill_id: workflowId},
        {queryParams: {project_id: projectId}, ...SINGLE_ATTEMPT},
    )) as {revisions?: Record<string, unknown>[]}
    // Filtering (no v0) and ordering are server-side; this only maps field names.
    return (data.revisions ?? [])
        .map(
            (rev): SkillRevision => ({
                id: String(rev.id ?? ""),
                version: rev.version != null ? String(rev.version).replace(/^v/, "") : undefined,
                message: typeof rev.message === "string" ? rev.message : undefined,
                createdAt: typeof rev.created_at === "string" ? rev.created_at : undefined,
                variantId:
                    typeof rev.workflow_variant_id === "string"
                        ? rev.workflow_variant_id
                        : undefined,
                skill:
                    rev.skill && typeof rev.skill === "object" && !Array.isArray(rev.skill)
                        ? (rev.skill as Record<string, unknown>)
                        : undefined,
            }),
        )
        .filter((rev) => rev.id)
}

export interface CommitSkillRevisionParams {
    projectId: string
    workflowId: string
    /** The skill content — server-validated against the SkillTemplate contract. */
    skill: Record<string, unknown>
    message?: string
    /** Optimistic concurrency: a moved head answers revision_conflict, never a clobber. */
    baseRevisionId?: string
}

/** Commits a new revision through the /skills facade; the server stamps flags + URI. */
export async function commitSkillRevision({
    projectId,
    workflowId,
    skill,
    message,
    baseRevisionId,
}: CommitSkillRevisionParams) {
    return getSkillsClient().commitSkillRevision(
        {
            skill_id: workflowId,
            skill,
            message: message || undefined,
            base_revision_id: baseRevisionId || undefined,
        },
        {queryParams: {project_id: projectId}, ...SINGLE_ATTEMPT},
    )
}

export interface FetchBuiltinSkillParams {
    projectId: string
    /** The reserved slug (`__ag__…`). */
    slug: string
}

/** The content of a skill that Agenta ships: the server answers from its static catalogue. */
export async function fetchBuiltinSkill({
    projectId,
    slug,
}: FetchBuiltinSkillParams): Promise<Record<string, unknown>> {
    const revision = await retrieveWorkflowRevision({projectId, workflowRef: {slug}})
    const skill = revision?.data?.parameters?.skill
    if (!skill || typeof skill !== "object") throw new Error(`No content for ${slug}.`)
    return {...skill}
}

/** Archive a registry skill (its slug stays reserved; unarchive brings it back). */
export async function archiveSkill({
    projectId,
    workflowId,
}: {
    projectId: string
    workflowId: string
}) {
    return getSkillsClient().archiveSkill(
        {skill_id: workflowId},
        {queryParams: {project_id: projectId}, ...SINGLE_ATTEMPT},
    )
}

export async function unarchiveSkill({
    projectId,
    workflowId,
}: {
    projectId: string
    workflowId: string
}) {
    return getSkillsClient().unarchiveSkill(
        {skill_id: workflowId},
        {queryParams: {project_id: projectId}, ...SINGLE_ATTEMPT},
    )
}

/** Read-only: compare one imported skill against its upstream origin. */
export async function checkSkillUpdate({
    projectId,
    workflowId,
}: {
    projectId: string
    workflowId: string
}): Promise<UpdateCheckResponse | null> {
    if (!projectId || !workflowId) return null
    const data = await getSkillsClient().checkSkillUpdate(
        {skill_id: workflowId},
        {queryParams: {project_id: projectId}, ...SINGLE_ATTEMPT},
    )
    return updateCheckResponseSchema.safeParse(data).data ?? null
}

/** Commit the upstream version of one imported skill as a new revision. */
export async function applySkillUpdate({
    projectId,
    workflowId,
}: {
    projectId: string
    workflowId: string
}): Promise<UpdateApplyResponse | null> {
    if (!projectId || !workflowId) return null
    const data = await getSkillsClient().applySkillUpdate(
        {skill_id: workflowId},
        {queryParams: {project_id: projectId}, ...SINGLE_ATTEMPT},
    )
    return updateApplyResponseSchema.safeParse(data).data ?? null
}

/** One skill's answer from a batch check; `check_failed` stands in for a rejected request. */
export interface SkillUpdateCheck {
    workflowId: string
    /** up_to_date | update_available | detached | missing_in_source | invalid_in_source | check_failed */
    status: string
}

/** Checks each skill against its upstream; one failure leaves the others' answers intact. */
export async function checkSkillUpdates({
    projectId,
    workflowIds,
}: {
    projectId: string
    workflowIds: string[]
}): Promise<SkillUpdateCheck[]> {
    const outcomes = await Promise.allSettled(
        workflowIds.map((workflowId) => checkSkillUpdate({projectId, workflowId})),
    )
    return outcomes.map((outcome, index) => ({
        workflowId: workflowIds[index],
        status:
            outcome.status === "fulfilled" && outcome.value?.status
                ? outcome.value.status
                : "check_failed",
    }))
}

/**
 * Commits the upstream version of each skill. allSettled, not all: one rejection must not
 * discard the successes, or the applied skills stay queued and a second press re-applies them.
 */
export async function applySkillUpdates({
    projectId,
    workflowIds,
}: {
    projectId: string
    workflowIds: string[]
}): Promise<{applied: string[]; failed: string[]}> {
    const outcomes = await Promise.allSettled(
        workflowIds.map((workflowId) => applySkillUpdate({projectId, workflowId})),
    )
    const applied: string[] = []
    const failed: string[] = []
    for (const [index, outcome] of outcomes.entries()) {
        if (outcome.status === "fulfilled" && outcome.value?.status === "updated")
            applied.push(workflowIds[index])
        else failed.push(workflowIds[index])
    }
    return {applied, failed}
}
