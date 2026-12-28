/** The kinds of page a chat link can name as a chip. */
export type EntityKind = "agent" | "skill" | "automation" | "session"

export interface EntityLink {
    kind: EntityKind
    /** The id, or the slug for a skill. */
    ref: string
    /** The page's path inside the app, without the `/m` base. */
    path: string
}

/** `/m/w/<ws>/p/<project>/<section>/<ref>`, or the old `/w/...` address that redirects to it. */
const ENTITY_PAGE =
    /^(?:\/m)?(\/w\/[^/]+\/p\/([^/]+)\/(agents|skills|automations|sessions)\/([^/]+))\/?$/

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SLUG = /^[\w.-]+$/

const KIND_OF_SECTION = {
    agents: "agent",
    skills: "skill",
    automations: "automation",
    sessions: "session",
} as const satisfies Record<string, EntityKind>

/**
 * The page a chat link opens, when it is an entity page of `projectId` on this origin (also
 * without its origin); null for any other link. A link to a view of the page (`?view=`) or to
 * anything under it is not the entity itself and returns null.
 */
export const entityOfLink = (
    href: string,
    projectId: string,
    origin: string,
): EntityLink | null => {
    // A relative spelling resolves against the chat's own address, not the origin.
    if (!/^https?:\/\//i.test(href) && !href.startsWith("/")) return null
    let url: URL
    try {
        url = new URL(href, origin)
    } catch {
        return null
    }
    if (url.origin !== origin || url.search || url.hash) return null
    const [, path, project, section, ref] = ENTITY_PAGE.exec(url.pathname) ?? []
    if (!path || !project || !ref) return null
    if (project.toLowerCase() !== projectId.toLowerCase()) return null
    const kind = KIND_OF_SECTION[section as keyof typeof KIND_OF_SECTION]
    if (kind === "skill") return SLUG.test(ref) ? {kind, ref, path} : null
    return UUID.test(ref) ? {kind, ref: ref.toLowerCase(), path} : null
}
