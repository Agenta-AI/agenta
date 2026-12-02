import {safeParseWithLogging} from "@agenta/entities/shared"
import {getOrganizationsClient, getProjectsClient} from "@agenta/sdk/resources"
import {isBillingEnabled} from "@agenta/shared/api"
import {DRIVE_QUERY_PARAM, withQueryParam} from "@agenta/shared/utils"
import {z} from "zod"

import {refreshSessionOutcome} from "./auth"

/** Mobile's own last-visited workspace/project, for `/m/` root resolution. */
export const LAST_CONTEXT_KEY = "agenta:mobile:last-context"

/** Desktop's continuity map ({[workspaceId]: projectId}) — read-only here. */
const DESKTOP_LAST_USED_KEY = "lastUsedProjectsByWorkspace"

export interface LastContext {
    workspaceId: string
    projectId: string
}

/**
 * Where a resolved context lands. The one place the mobile "project home" route is spelled
 * out — the root resolver and every `/w/...` index gate forward here.
 */
export const projectHomeUrl = ({workspaceId, projectId}: LastContext): string =>
    `/w/${encodeURIComponent(workspaceId)}/p/${encodeURIComponent(projectId)}/apps`

/** Sections whose list page means the same thing in every project. */
const PROJECT_LIST_SECTIONS = new Set([
    "agents",
    "apps",
    "automations",
    "observability",
    "sessions",
    "skills",
    "templates",
])

export const isProjectPath = (asPath: string): boolean => PROJECT_PATH.test(asPath)

/**
 * Where a project switch lands from `asPath`: the same section in the next project. Settings
 * keeps its tab; an entity of the old project falls back to its section's list.
 */
export const projectSwitchUrl = (asPath: string, next: LastContext): string => {
    const match = PROJECT_PATH.exec(asPath)
    if (!match) return projectHomeUrl(next)
    if (match[2] === encodeURIComponent(next.projectId)) return asPath
    const url = new URL(match[3], "http://x")
    const section = url.pathname.split("/")[1] ?? ""
    const base = `/w/${encodeURIComponent(next.workspaceId)}/p/${encodeURIComponent(next.projectId)}`
    // A drive is the old project's: the next project's drive list.
    if (section === "drives") return `${base}/settings?tab=drives`
    if (section === "settings") {
        const tab = url.searchParams.get("tab")
        return tab ? `${base}/settings?tab=${encodeURIComponent(tab)}` : `${base}/settings`
    }
    if (PROJECT_LIST_SECTIONS.has(section)) return `${base}/${section}`
    return projectHomeUrl(next)
}

export const projectOnboardingUrl = ({workspaceId, projectId}: LastContext): string =>
    `/w/${encodeURIComponent(workspaceId)}/p/${encodeURIComponent(projectId)}/onboarding`

/** A website template link lands on that template's create step instead of the project home. */
export const projectTemplateUrl = ({workspaceId, projectId}: LastContext, templateKey: string) =>
    `/w/${encodeURIComponent(workspaceId)}/p/${encodeURIComponent(projectId)}/agents/new?template=${encodeURIComponent(templateKey)}`

const PENDING_TEMPLATE_KEY = "agenta:mobile:pending-template"
/** Long enough to sign up and verify an email; the desktop capture uses the same window. */
const PENDING_TEMPLATE_TTL_MS = 30 * 60 * 1000

/**
 * Keep a website template key across sign-in. The trip through `/auth` (and an OAuth provider)
 * drops the URL's query, so the `/m` root would otherwise land on the project home.
 */
export function rememberTemplateKey(key: string, now = Date.now()): void {
    try {
        localStorage.setItem(PENDING_TEMPLATE_KEY, JSON.stringify({key, capturedAt: now}))
    } catch {
        // storage unavailable (private mode / quota) — continuity is best-effort
    }
}

/**
 * The remembered template key, or "" when none is kept or it has expired. Reading does not
 * forget it: the `/m` root can resolve more than once while it settles (a remembered project,
 * then the fetched tree; React's development double run), and every run must still see the
 * key. The template screen forgets it once it has the key on its URL.
 */
export function peekTemplateKey(now = Date.now()): string {
    try {
        const raw = localStorage.getItem(PENDING_TEMPLATE_KEY)
        const parsed = raw ? (JSON.parse(raw) as {key?: unknown; capturedAt?: unknown}) : null
        if (
            parsed &&
            typeof parsed.key === "string" &&
            typeof parsed.capturedAt === "number" &&
            now - parsed.capturedAt <= PENDING_TEMPLATE_TTL_MS
        ) {
            return parsed.key.trim()
        }
        return ""
    } catch {
        return ""
    }
}

/** Forget the remembered template key; the template screen calls this once it has arrived. */
export function forgetTemplateKey(): void {
    try {
        localStorage.removeItem(PENDING_TEMPLATE_KEY)
    } catch {
        // storage unavailable — nothing was kept
    }
}

/** Settings -> LLM providers: where a key is added or a subscription signed in again. */
export const llmProvidersUrl = ({workspaceId, projectId}: LastContext): string =>
    `/w/${encodeURIComponent(workspaceId)}/p/${encodeURIComponent(projectId)}/settings?tab=llms`

/** Settings -> Drives: the project's drive list. */
export const drivesUrl = ({workspaceId, projectId}: LastContext): string =>
    `/w/${encodeURIComponent(workspaceId)}/p/${encodeURIComponent(projectId)}/settings?tab=drives`

/** One drive's page; `drive` is the `?drive=` selection (a trailing slash marks a folder). */
export const drivePageUrl = (
    {workspaceId, projectId}: LastContext,
    slug: string,
    drive?: string,
): string => {
    const page = `/w/${encodeURIComponent(workspaceId)}/p/${encodeURIComponent(projectId)}/drives/${encodeURIComponent(slug)}`
    return drive == null ? page : withQueryParam(`http://x${page}`, DRIVE_QUERY_PARAM, drive)
}

export const billingUrl = ({workspaceId, projectId}: LastContext): string =>
    `/w/${encodeURIComponent(workspaceId)}/p/${encodeURIComponent(projectId)}/settings?tab=billing`

export const licenseUrl = ({workspaceId, projectId}: LastContext): string =>
    `/w/${encodeURIComponent(workspaceId)}/p/${encodeURIComponent(projectId)}/settings?tab=license`

const PENDING_LICENSE_KEY = "agenta:mobile:pending-license-key"

/**
 * Keep the key of a license activation link out of the address bar, where analytics events
 * would carry it, and across sign-in, which drops the URL. Session storage: the key stays in
 * this tab only.
 */
export function rememberLicenseKey(key: string): void {
    try {
        sessionStorage.setItem(PENDING_LICENSE_KEY, key)
    } catch {
        // storage unavailable — the link must be opened again after sign-in
    }
}

/**
 * Move the `#key=` of an activation link into session storage and out of the address bar. The
 * `/m/settings` page calls this during its first render: before analytics loads and sends the
 * page address, and before a sign-in redirect drops it. With billing on there is no instance
 * license, so the key is only removed.
 */
export function takeLicenseLinkKey(): void {
    if (typeof window === "undefined") return
    const key = new URLSearchParams(window.location.hash.replace(/^#/, "")).get("key")?.trim()
    if (!key) return
    if (!isBillingEnabled()) rememberLicenseKey(key)
    const {pathname, search} = window.location
    window.history.replaceState(window.history.state, "", `${pathname}${search}`)
}

export function peekLicenseKey(): string {
    try {
        return sessionStorage.getItem(PENDING_LICENSE_KEY)?.trim() ?? ""
    } catch {
        return ""
    }
}

/** Forget the activation link key; the License page calls this once it holds the key. */
export function forgetLicenseKey(): void {
    try {
        sessionStorage.removeItem(PENDING_LICENSE_KEY)
    } catch {
        // storage unavailable — nothing was kept
    }
}

/**
 * The `/w/<segment>` a project routes under: its organization id. Workspace removal step 2
 * answers the organization id where a workspace id was, and during the rollout an older API
 * pod still answers the legacy workspace id for the same project, so routing keys on the
 * organization, which never changes. A row without one (older API) keeps its workspace id.
 */
export const projectRouteSegment = (project: {
    organization_id?: string | null
    workspace_id?: string | null
}): string | undefined => project.organization_id || project.workspace_id || undefined

const PROJECT_PATH = /^\/w\/([^/?#]+)\/p\/([^/?#]+)(.*)$/

/**
 * The same route with the project's organization id in the `/w/<segment>` part, or null when
 * the URL already names it (or the project is not in the list, or the list is not loaded).
 * A legacy workspace id in a bookmark or a link is rewritten once; the rewrite cannot loop,
 * because its result names the organization.
 */
export function canonicalProjectPath(
    asPath: string,
    projects: MobileProject[] | undefined,
): string | null {
    const match = PROJECT_PATH.exec(asPath)
    if (!match || !projects) return null
    const [, segment, projectSegment, rest] = match
    const projectId = decodeURIComponent(projectSegment)
    const project = projects.find((row) => row.project_id === projectId)
    const organizationId = project?.organization_id
    if (!organizationId || decodeURIComponent(segment) === organizationId) return null
    return `/w/${encodeURIComponent(organizationId)}/p/${projectSegment}${rest}`
}

export function writeLastContext(context: LastContext): void {
    try {
        localStorage.setItem(LAST_CONTEXT_KEY, JSON.stringify(context))
    } catch {
        // storage unavailable (private mode / quota) — continuity is best-effort
    }
}

/**
 * Forget the fast-path pair. Called when the stored project will not load, so `/m/` stops
 * forwarding into a route that cannot render. Safe to over-call: `ContextSync` rewrites the
 * pair on the next project that does load.
 */
export function clearLastContext(): void {
    try {
        localStorage.removeItem(LAST_CONTEXT_KEY)
    } catch {
        // storage unavailable (private mode / quota) — continuity is best-effort
    }
}

export function readLastContext(): LastContext | null {
    try {
        const raw = localStorage.getItem(LAST_CONTEXT_KEY)
        if (!raw) return null
        const parsed = JSON.parse(raw) as Partial<LastContext> | null
        if (
            parsed &&
            typeof parsed.workspaceId === "string" &&
            typeof parsed.projectId === "string"
        ) {
            return {workspaceId: parsed.workspaceId, projectId: parsed.projectId}
        }
        return null
    } catch {
        return null
    }
}

export function readDesktopLastUsed(): Record<string, string> {
    try {
        const raw = localStorage.getItem(DESKTOP_LAST_USED_KEY)
        const parsed = raw ? (JSON.parse(raw) as unknown) : null
        if (!parsed || typeof parsed !== "object") return {}
        const entries = Object.entries(parsed as Record<string, unknown>).filter(
            (entry): entry is [string, string] => typeof entry[1] === "string" && entry[1] !== "",
        )
        return Object.fromEntries(entries)
    } catch {
        return {}
    }
}

// Minimal boundary schema: Fern's compile-time types under-declare backend
// extra="allow" fields, so the local schema is the independent drift check.
const projectRowSchema = z.object({
    project_id: z.string(),
    project_name: z.string(),
    workspace_id: z.string().nullish(),
    workspace_name: z.string().nullish(),
    // The switcher names the organization, as the desktop rail does: every project sits in
    // one workspace called "Default".
    organization_id: z.string().nullish(),
    organization_name: z.string().nullish(),
    // Only the settings list reads these two; every other consumer ignores them. They stay
    // optional because the schema is a drift check, not a contract we want to fail on.
    user_role: z.string().nullish(),
    is_default_project: z.boolean().optional(),
})

export type MobileProject = z.infer<typeof projectRowSchema>

export type ProjectsResult =
    | {kind: "ok"; projects: MobileProject[]}
    | {kind: "unauthenticated"}
    | {kind: "error"}

async function fetchProjectsOnce(): Promise<ProjectsResult> {
    try {
        const data = await getProjectsClient().getProjects()
        const projects = safeParseWithLogging(z.array(projectRowSchema), data, "[fetchProjects]")
        if (!projects) return {kind: "error"}
        return {kind: "ok", projects}
    } catch (error) {
        const status = (error as {statusCode?: number} | null)?.statusCode
        if (status === 401 || status === 403) return {kind: "unauthenticated"}
        // The API answers 404 for a person with no project, for example one who signed up
        // when the instance was at its organization limit.
        if (status === 404) return {kind: "ok", projects: []}
        return {kind: "error"}
    }
}

/**
 * Whether the signed-in person belongs to any organization. Read when the project list is
 * empty: a person without one (sign-up at the instance's organization limit, or refused as an
 * owner) needs an invitation, while a member may only lack a project.
 */
export async function fetchHasOrganization(): Promise<boolean> {
    const organizations = await getOrganizationsClient().listOrganizations()
    return Array.isArray(organizations) && organizations.length > 0
}

export async function fetchProjects(): Promise<ProjectsResult> {
    const first = await fetchProjectsOnce()
    if (first.kind !== "unauthenticated") return first
    // An expired access token is not signed-out: try one cookie refresh, then retry once before
    // letting the unauthenticated verdict stand.
    const outcome = await refreshSessionOutcome()
    // An unreachable refresh is not a sign-out: a backend that is up but not yet serving answers
    // 401 to both calls. Report a transient error: AuthGate reads it as "unknown", does not
    // redirect, and checks again on window focus.
    if (outcome === "unreachable") return {kind: "error"}
    if (outcome === "signed-out") return first
    return fetchProjectsOnce()
}
