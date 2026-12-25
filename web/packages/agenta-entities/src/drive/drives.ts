/**
 * The drives of a session's agent: the `drives` entries of its configuration, resolved by slug to
 * their active mounts. The runner links each drive into the session folder at `drives/<slug>/`, and
 * the home drive (`home_drive`) also at `agent-files/`. The files pane shows the home drive once,
 * under `agent-files/`, and every other drive under `drives/<slug>/`.
 *
 * A configuration without a `drives` list was saved before drives were listed: its home drive is
 * the agent's drive found by the agent id, and it has no other drives.
 */
import {projectIdAtom} from "@agenta/shared/state"
import {firstReadFailed} from "@agenta/shared/utils"
import {atom, type Atom} from "jotai"
import {selectAtom} from "jotai/utils"
import {atomFamily} from "jotai-family"
import {atomWithQuery} from "jotai-tanstack-query"

import {queryMountsBySlugs, type Mount} from "@agenta/entities/session"
import {
    retrievedWorkflowRevisionFamilyKey,
    retrievedWorkflowRevisionQueryAtomFamily,
    workflowMolecule,
} from "@agenta/entities/workflow"

import {agentMountQueryFamily} from "./agentDrive"
import {cleanPath} from "./driveTree"

/** The session folder that holds a link per drive (runner: `DRIVES_DIR_NAME`). */
export const DRIVES_DIR = "drives"

export type DriveAccess = "read" | "read-write"

export interface DriveEntry {
    slug: string
    access: DriveAccess
}

export interface Drive extends DriveEntry {
    mount: Mount
}

/** A configuration's `drives` entries and the slug of its home drive. */
export interface AgentDriveConfig {
    entries: DriveEntry[]
    /** `home_drive` when it names an entry, else null. */
    homeSlug: string | null
}

/**
 * The drives of `parameters.agent`, each slug once; anything malformed is skipped. Null when the
 * configuration has no `drives` list, which means the agent's drive found by its id.
 */
export const agentDriveConfig = (parameters: unknown): AgentDriveConfig | null => {
    const agent = (parameters as {agent?: unknown} | null | undefined)?.agent
    const {drives, home_drive: home} = (agent ?? {}) as {drives?: unknown; home_drive?: unknown}
    if (!Array.isArray(drives)) return null
    const entries: DriveEntry[] = []
    const seen = new Set<string>()
    for (const entry of drives) {
        if (!entry || typeof entry !== "object") continue
        const {slug, access} = entry as Record<string, unknown>
        if (typeof slug !== "string" || !slug || seen.has(slug)) continue
        seen.add(slug)
        entries.push({slug, access: access === "read" ? "read" : "read-write"})
    }
    const homeSlug = typeof home === "string" && seen.has(home) ? home : null
    return {entries, homeSlug}
}

/** Keep the entries whose slug has an active mount, in configuration order. */
export const matchDrives = (entries: readonly DriveEntry[], mounts: readonly Mount[]): Drive[] => {
    const bySlug = new Map(mounts.filter((m) => m.slug).map((m) => [m.slug as string, m]))
    return entries.flatMap((entry) => {
        const mount = bySlug.get(entry.slug)
        return mount ? [{...entry, mount}] : []
    })
}

/** The presented folder of a drive: `drives/<slug>`. */
export const driveDir = (slug: string): string => `${DRIVES_DIR}/${slug}`

/** The drive a presented path falls under, and the path relative to that drive's root. */
export const resolveDrivePath = <D extends {slug: string}>(
    path: string,
    drives: readonly D[],
): {drive: D; path: string} | null => {
    const rel = cleanPath(path)
    if (!rel.startsWith(`${DRIVES_DIR}/`)) return null
    for (const drive of drives) {
        const dir = driveDir(drive.slug)
        if (rel === dir) return {drive, path: ""}
        if (rel.startsWith(`${dir}/`)) return {drive, path: rel.slice(dir.length + 1)}
    }
    return null
}

export interface AgentDrivesState {
    /** The home drive's mount, shown under `agent-files/`. */
    homeMount: Mount | null
    /** The configured home slug; null without a `drives` list or without a home. */
    homeSlug: string | null
    /** Every configured entry, the home included, resolved or not. */
    entries: DriveEntry[]
    /** The drives other than the home with an active mount, in configuration order. */
    otherDrives: Drive[]
    /** Every drive with an active mount, the home included: each is linked at `drives/<slug>`. */
    linked: Drive[]
    /** The configuration or a lookup is still in flight. */
    isPending: boolean
    isFetching: boolean
    /** A lookup failed, so drives the configuration names may be missing. */
    isError: boolean
    refetch: () => void
}

type ResolvedDrives = Pick<
    AgentDrivesState,
    "homeMount" | "homeSlug" | "entries" | "otherDrives" | "linked"
>

const NO_ENTRIES: DriveEntry[] = []
const NO_DRIVES: Drive[] = []
const NOTHING: ResolvedDrives = {
    homeMount: null,
    homeSlug: null,
    entries: NO_ENTRIES,
    otherDrives: NO_DRIVES,
    linked: NO_DRIVES,
}
const noop = () => {}

/** `pending` (the revision is loading), `failed:<revision id>` (it did not load),
 * `failed-retrieve:<revision id>` (its read by reference did not load), `legacy:<artifact id>`,
 * or `listed:<entries and home>`. */
type ConfigKey = string
const PENDING_KEY = "pending"
const FAILED_PREFIX = "failed:"
const RETRIEVE_FAILED_PREFIX = "failed-retrieve:"

/** A revision read by reference: the endpoint also serves static catalog revisions. */
const revisionByReference = (revisionId: string) =>
    retrievedWorkflowRevisionQueryAtomFamily(
        retrievedWorkflowRevisionFamilyKey({revision: {id: revisionId}}),
    )

const configKeyOf = (config: AgentDriveConfig | null, artifactId: string): ConfigKey =>
    config ? `listed:${JSON.stringify(config)}` : `legacy:${artifactId}`

const configOfKey = (key: ConfigKey): AgentDriveConfig | null =>
    key.startsWith("listed:") ? (JSON.parse(key.slice("listed:".length)) as AgentDriveConfig) : null

const slugsKeyOf = (entries: readonly DriveEntry[]) => entries.map((e) => e.slug).join("\n")

/** The project's active drives with these slugs (newline-joined); null when the lookup failed. */
export const driveMountsQueryFamily = atomFamily((slugsKey: string) =>
    atomWithQuery<Mount[] | null>((get) => {
        const projectId = get(projectIdAtom) ?? ""
        const slugs = slugsKey ? slugsKey.split("\n") : []
        return {
            queryKey: ["mounts", "slugs", projectId, slugsKey],
            // A failed lookup throws rather than answering null, so the query client retries it
            // instead of caching the failure as an answer (see `readOrThrow` in session/state/mounts).
            queryFn: async ({signal}) => {
                if (!projectId || !slugs.length) return null
                const mounts = await queryMountsBySlugs({slugs, projectId, abortSignal: signal})
                if (mounts === null) throw new Error("[driveMounts] failed")
                return mounts
            },
            enabled: Boolean(projectId && slugs.length),
            staleTime: 60_000,
            refetchOnWindowFocus: false,
        }
    }),
)

/** The lookup's answer alone, so the drives recompute when it changes and not on a fetch flag. */
const driveMountsDataFamily = atomFamily((slugsKey: string) =>
    selectAtom(driveMountsQueryFamily(slugsKey), (query) => query.data),
)

/** The names of the drives with these slugs (joined by a newline), by slug. Undefined until the
 * lookup answers; a slug the project has no drive for is left out. */
export const driveNamesBySlugAtomFamily = atomFamily((slugs: string) =>
    atom((get): Readonly<Record<string, string>> | undefined => {
        const mounts = get(driveMountsDataFamily(slugs))
        if (!mounts) return undefined
        return Object.fromEntries(
            mounts.flatMap((mount) =>
                mount.slug && mount.name?.trim() ? [[mount.slug, mount.name.trim()]] : [],
            ),
        )
    }),
)

const legacyHomeDataFamily = atomFamily((artifactId: string) =>
    selectAtom(agentMountQueryFamily(artifactId), (query) => query.data ?? null),
)

const resolvedDrivesFamily = atomFamily((key: ConfigKey) =>
    atom((get): ResolvedDrives => {
        if (
            key === PENDING_KEY ||
            key.startsWith(FAILED_PREFIX) ||
            key.startsWith(RETRIEVE_FAILED_PREFIX)
        )
            return NOTHING
        const config = configOfKey(key)
        if (!config) {
            const artifactId = key.slice("legacy:".length)
            const homeMount = artifactId ? get(legacyHomeDataFamily(artifactId)) : null
            return homeMount ? {...NOTHING, homeMount} : NOTHING
        }
        if (!config.entries.length) return NOTHING
        const mounts = get(driveMountsDataFamily(slugsKeyOf(config.entries))) ?? []
        const linked = matchDrives(config.entries, mounts)
        return {
            homeMount: linked.find((d) => d.slug === config.homeSlug)?.mount ?? null,
            homeSlug: config.homeSlug,
            entries: config.entries,
            otherDrives: linked.filter((d) => d.slug !== config.homeSlug),
            linked,
        }
    }),
)

const IDLE: AgentDrivesState = {
    ...NOTHING,
    isPending: false,
    isFetching: false,
    isError: false,
    refetch: noop,
}

const drivesStateFamily = atomFamily((key: ConfigKey) =>
    atom((get): AgentDrivesState => {
        if (key === PENDING_KEY) return {...IDLE, isPending: true}
        // The revision did not load, so its drives are unknown: an error with a retry of the
        // revision, never the lookup of a configuration without a `drives` list.
        if (key.startsWith(RETRIEVE_FAILED_PREFIX)) {
            const query = get(revisionByReference(key.slice(RETRIEVE_FAILED_PREFIX.length)))
            return {
                ...IDLE,
                isPending: query.isPending,
                isFetching: query.isFetching,
                isError: true,
                refetch: () => void query.refetch(),
            }
        }
        if (key.startsWith(FAILED_PREFIX)) {
            const query = get(workflowMolecule.atoms.query(key.slice(FAILED_PREFIX.length)))
            return {
                ...IDLE,
                isPending: query.isPending,
                isFetching: query.isFetching,
                isError: true,
                refetch: () => void query.refetch(),
            }
        }
        const resolved = get(resolvedDrivesFamily(key))
        const config = configOfKey(key)
        if (!config) {
            const artifactId = key.slice("legacy:".length)
            if (!artifactId) return IDLE
            const query = get(agentMountQueryFamily(artifactId))
            const failed = firstReadFailed(query)
            return {
                ...resolved,
                isPending: query.isPending && !failed,
                isFetching: query.isFetching,
                isError: query.isError || failed,
                refetch: () => void query.refetch(),
            }
        }
        if (!config.entries.length) return IDLE
        const query = get(driveMountsQueryFamily(slugsKeyOf(config.entries)))
        return {
            ...resolved,
            isPending: query.isPending && query.fetchStatus !== "idle",
            isFetching: query.isFetching,
            // The API helper answers null for a failed request.
            isError: query.isError || (!query.isPending && query.data === null),
            refetch: () => void query.refetch(),
        }
    }),
)

/** The drives of a configuration given as parameters (undefined while it loads). */
export const agentDrivesStateForParameters = (
    parameters: unknown,
    artifactId: string,
): Atom<AgentDrivesState> =>
    drivesStateFamily(
        parameters === undefined
            ? PENDING_KEY
            : configKeyOf(agentDriveConfig(parameters), artifactId),
    )

/** The config key of a revision: pending while it loads; without a revision, the legacy lookup.
 * A revision the database does not hold is read by reference, which also serves a static catalog
 * revision (a reserved `__ag__*` agent has no row). */
const revisionConfigKeyFamily = atomFamily((key: string) =>
    atom((get): ConfigKey => {
        const [revisionId, artifactId] = key.split("\n")
        if (!revisionId) return configKeyOf(null, artifactId)
        const parameters = get(workflowMolecule.selectors.parameters(revisionId))
        if (parameters != null) return configKeyOf(agentDriveConfig(parameters), artifactId)
        const query = get(workflowMolecule.selectors.query(revisionId))
        if (query.isPending) return PENDING_KEY
        if (query.isError) return `${FAILED_PREFIX}${revisionId}`
        if (query.data != null) return configKeyOf(null, artifactId)
        const retrieved = get(revisionByReference(revisionId))
        if (retrieved.isPending) return PENDING_KEY
        if (retrieved.isError) return `${RETRIEVE_FAILED_PREFIX}${revisionId}`
        return configKeyOf(agentDriveConfig(retrieved.data?.parameters ?? null), artifactId)
    }),
)

const agentDrivesStateFamily = atomFamily((key: string) =>
    atom((get) => get(drivesStateFamily(get(revisionConfigKeyFamily(key))))),
)

/**
 * The drives of the revision a session runs. Without a revision id, the agent's drive found by its
 * artifact id; with neither, nothing and no request.
 */
export const agentDrivesStateAtom = (
    revisionId?: string | null,
    artifactId?: string | null,
): Atom<AgentDrivesState> => agentDrivesStateFamily(`${revisionId ?? ""}\n${artifactId ?? ""}`)
