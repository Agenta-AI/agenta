/**
 * Centralized query state for mounts (drives) — the single data source every mount surface
 * shares (config-panel Session drive, chat right-panel Mounts tab, SessionInspector).
 *
 * Why atoms instead of per-component useQuery: (1) all surfaces dedupe onto one cache entry per
 * key; (2) OTHER chains can trigger revalidation — there is no live backend channel for mount
 * changes, so the chat invalidates after each finished turn via {@link revalidateSessionMountsAtom}
 * and any surface (open now or expanded later) picks the fresh listing up; (3) fetch behavior
 * (priority, staleTime) is tuned in exactly one place. All reads are low-priority — mounts are
 * never render-critical.
 */
import {projectIdAtom} from "@agenta/shared/state"
import {atom} from "jotai"
import {atomFamily} from "jotai-family"
import {atomWithQuery, queryClientAtom} from "jotai-tanstack-query"

import {
    listMountFolder,
    queryLatestMountFiles,
    queryMountDir,
    queryMountFiles,
    querySessionMounts,
    readMountFile,
    type MountFilesPage,
} from "../api/api"
import {parentFolderOf, listedEntryAt} from "../core/pathUtils"
import type {Mount, MountFile} from "../core/schema"

// Query keys, factored so the revalidate atom and the families can never drift.
export const sessionMountsQueryKey = (projectId: string, sessionId: string) =>
    ["session", "mounts", projectId, sessionId] as const
export const mountFilesQueryKey = (projectId: string, mountId: string, includeGitignored = false) =>
    ["mounts", "files", projectId, mountId, includeGitignored] as const
export const latestMountFilesQueryKey = (
    projectId: string,
    mountId: string,
    order: string,
    limit: number,
) => ["mounts", "files-latest", projectId, mountId, order, limit] as const
export const mountFileContentQueryKey = (projectId: string, mountId: string, path: string) =>
    ["mounts", "file", projectId, mountId, path] as const
export const mountRootQueryKey = (projectId: string, mountId: string) =>
    ["mounts", "files-root", projectId, mountId] as const
export const mountDirQueryKey = (
    projectId: string,
    mountId: string,
    path: string,
    includeGitignored = false,
) => ["mounts", "files-dir", projectId, mountId, path, includeGitignored] as const

// Under the `files-dir` prefix so the session revalidation covers it.
export const mountFolderListingQueryKey = (projectId: string, mountId: string, path: string) =>
    ["mounts", "files-dir", projectId, mountId, path, "raw"] as const

/**
 * A drive read: the summary's counts and roots, and the drawer's folder listings. The API helpers
 * answer `null` for a failed request; returned as data, that `null` is a SUCCESS to the query
 * client: it never retries, and a recovered network or a refreshed session never heals it. The
 * summary kept its "couldn't load" warning, and the drawer its missing folder, until a turn ended
 * or someone pressed Try again. Throwing instead lets the client retry the blip and report
 * `isError` only when the retries fail too. Without a scope no request ran, so that `null` stays
 * an answer.
 */
async function readOrThrow<T>(
    label: string,
    scoped: boolean,
    read: () => Promise<T | null>,
): Promise<T | null> {
    if (!scoped) return null
    const value = await read()
    if (value === null) throw new Error(`${label} failed`)
    return value
}

/** The mounts (drives) bound to one session. */
export const sessionMountsQueryFamily = atomFamily((sessionId: string) =>
    atomWithQuery<Mount[] | null>((get) => {
        const projectId = get(projectIdAtom) ?? ""
        return {
            queryKey: sessionMountsQueryKey(projectId, sessionId),
            queryFn: ({signal}) =>
                readOrThrow("[sessionMounts]", Boolean(sessionId && projectId), () =>
                    querySessionMounts({
                        sessionId,
                        projectId,
                        abortSignal: signal,
                        lowPriority: true,
                    }),
                ),
            enabled: Boolean(sessionId && projectId),
            staleTime: 30_000,
            refetchOnWindowFocus: false,
        }
    }),
)

/** One mount's full file tree (folded to a one-level view client-side via `deriveMountRows`).
 * `includeGitignored` (default false) surfaces `.gitignore`d files too — the drawer's search uses it
 * when the "show git-ignored files" toggle is on. */
export const mountFilesQueryFamily = atomFamily(
    ({mountId, includeGitignored = false}: {mountId: string; includeGitignored?: boolean}) =>
        atomWithQuery<MountFile[] | null>((get) => {
            const projectId = get(projectIdAtom) ?? ""
            return {
                queryKey: mountFilesQueryKey(projectId, mountId, includeGitignored),
                queryFn: ({signal}) =>
                    readOrThrow("[mountFiles]", Boolean(mountId && projectId), () =>
                        queryMountFiles({
                            mountId,
                            projectId,
                            includeGitignored,
                            abortSignal: signal,
                            lowPriority: true,
                        }),
                    ),
                enabled: Boolean(mountId && projectId),
                staleTime: 30_000,
                refetchOnWindowFocus: false,
            }
        }),
    (a, b) =>
        a.mountId === b.mountId && Boolean(a.includeGitignored) === Boolean(b.includeGitignored),
)

/**
 * The latest N files of a mount (backend-sorted + limited), for the summary surfaces that show a
 * handful of recent files. Unlike {@link mountFilesQueryFamily} this never pulls the whole tree into
 * the client, so it scales past tens of thousands of files.
 */
export const latestMountFilesQueryFamily = atomFamily(
    ({
        mountId,
        limit,
        order,
    }: {
        mountId: string
        limit: number
        order?: "recent" | "name" | "path"
    }) =>
        atomWithQuery<MountFilesPage | null>((get) => {
            const projectId = get(projectIdAtom) ?? ""
            return {
                queryKey: latestMountFilesQueryKey(projectId, mountId, order ?? "none", limit),
                queryFn: ({signal}) =>
                    readOrThrow("[latestMountFiles]", Boolean(mountId && projectId), () =>
                        queryLatestMountFiles({
                            mountId,
                            projectId,
                            order,
                            limit,
                            abortSignal: signal,
                            lowPriority: true,
                        }),
                    ),
                enabled: Boolean(mountId && projectId),
                staleTime: 30_000,
                refetchOnWindowFocus: false,
            }
        }),
    (a, b) => a.mountId === b.mountId && a.limit === b.limit && a.order === b.order,
)

/**
 * A mount's TOP-LEVEL entries only (`depth=1` — one server-side delimiter listing), for the summary
 * surfaces to show "what's in this drive" when the record log holds no recent changes. Constant cost
 * regardless of tree size, so it's safe to run from the always-mounted chrome.
 */
export const mountRootQueryFamily = atomFamily((mountId: string) =>
    atomWithQuery<MountFile[] | null>((get) => {
        const projectId = get(projectIdAtom) ?? ""
        return {
            queryKey: mountRootQueryKey(projectId, mountId),
            queryFn: ({signal}) =>
                readOrThrow("[mountRoot]", Boolean(mountId && projectId), () =>
                    queryMountDir({
                        mountId,
                        projectId,
                        path: "",
                        abortSignal: signal,
                        lowPriority: true,
                    }),
                ),
            enabled: Boolean(mountId && projectId),
            staleTime: 30_000,
            refetchOnWindowFocus: false,
        }
    }),
)

/**
 * ONE directory level of a mount (`depth=1`, WITH folder child-counts) — the unit the lazy drawer
 * loads as you navigate. Keyed by `(mountId, path)` so every visited directory caches independently;
 * opening a huge mount fetches only the root, and each folder its own level on demand. `path=""` is
 * the root. Distinct from {@link mountRootQueryFamily} (the count-free summary root).
 */
export const mountDirQueryFamily = atomFamily(
    ({
        mountId,
        path,
        includeGitignored = false,
    }: {
        mountId: string
        path: string
        /** Include `.gitignore`d entries too (the "show git-ignored files" toggle). */
        includeGitignored?: boolean
    }) =>
        atomWithQuery<MountFile[] | null>((get) => {
            const projectId = get(projectIdAtom) ?? ""
            return {
                queryKey: mountDirQueryKey(projectId, mountId, path, includeGitignored),
                queryFn: ({signal}) =>
                    readOrThrow("[mountDir]", Boolean(mountId && projectId), () =>
                        queryMountDir({
                            mountId,
                            projectId,
                            path,
                            withCounts: true,
                            includeGitignored,
                            abortSignal: signal,
                            lowPriority: true,
                        }),
                    ),
                enabled: Boolean(mountId && projectId),
                staleTime: 30_000,
                refetchOnWindowFocus: false,
            }
        }),
    (a, b) =>
        a.mountId === b.mountId &&
        a.path === b.path &&
        Boolean(a.includeGitignored) === Boolean(b.includeGitignored),
)

/** ONE raw folder level (no git pruning, no counts), shared by every existence check in it. */
export const mountFolderListingQueryFamily = atomFamily(
    ({mountId, path}: {mountId: string; path: string}) =>
        atomWithQuery<MountFile[] | null>((get) => {
            const projectId = get(projectIdAtom) ?? ""
            return {
                queryKey: mountFolderListingQueryKey(projectId, mountId, path),
                queryFn: ({signal}) =>
                    listMountFolder({mountId, projectId, path, abortSignal: signal}),
                enabled: Boolean(mountId && projectId),
                staleTime: 30_000,
                refetchOnWindowFocus: false,
            }
        }),
    (a, b) => a.mountId === b.mountId && a.path === b.path,
)

/** Whether `path` is a file, from its parent folder's listing; `null` while unknown. */
export const mountFileExistsAtomFamily = atomFamily(
    ({mountId, path}: {mountId: string; path: string}) =>
        atom<boolean | null>((get) => {
            if (!mountId || !path) return null
            const listing = get(
                mountFolderListingQueryFamily({mountId, path: parentFolderOf(path)}),
            )
            if (listing.data === undefined) return null
            const entry = listedEntryAt(listing.data ?? [], path)
            return Boolean(entry && !entry.is_folder)
        }),
    (a, b) => a.mountId === b.mountId && a.path === b.path,
)

/** One mount file's text content. Bodies can be ~1.5 MB strings, so retention is short:
 * a minute after the last viewer unmounts the string is dropped (refetch is cheap). */
// Keyed by one string: an object key with a comparator is a linear scan on every lookup.
const mountFileContentByKey = atomFamily((key: string) =>
    atomWithQuery<string | null>((get) => {
        const [mountId, path] = key.split("\0")
        const projectId = get(projectIdAtom) ?? ""
        return {
            queryKey: mountFileContentQueryKey(projectId, mountId, path),
            queryFn: ({signal}) => readMountFile({mountId, projectId, abortSignal: signal, path}),
            enabled: Boolean(mountId && path && projectId),
            staleTime: 30_000,
            gcTime: 60_000,
            refetchOnWindowFocus: false,
        }
    }),
)

export const mountFileContentQueryFamily = ({mountId, path}: {mountId: string; path: string}) =>
    mountFileContentByKey(`${mountId}\0${path}`)

/**
 * Load again the open folder listings that failed. A drive's Try again must run this next to its own
 * reads: once those recover, the explorer waits for its root listing, which nothing else refetches.
 */
export const retryFailedMountDirsAtom = atom(null, (get) => {
    const projectId = get(projectIdAtom) ?? ""
    if (!projectId) return
    void get(queryClientAtom).refetchQueries({
        queryKey: ["mounts", "files-dir", projectId],
        type: "active",
        predicate: (query) => query.state.status === "error",
    })
})

/**
 * Mark one session's drive data stale: the mount list, plus the file listing and file contents
 * of every mount already known to belong to it. Active (mounted) queries refetch immediately;
 * inactive ones refetch on next expand — which is exactly the "opened the drive before the run,
 * reopen after" staleness fix. Fire-and-forget: call after any event that may have changed files
 * (a finished turn today; specific stream events later).
 */
export const revalidateSessionMountsAtom = atom(null, (get, _set, sessionId: string) => {
    const projectId = get(projectIdAtom) ?? ""
    if (!projectId || !sessionId) return
    const queryClient = get(queryClientAtom)

    // `cancelRefetch: false` — a turn streaming/finishing (incl. the SDK auto-resuming the last turn
    // on reload) fires this while the FIRST mount fetch may still be in flight; the default would
    // CANCEL that in-flight request and start another (the duplicate `?…&limit=5` seen on reload).
    // An in-flight fetch already returns fresh data, so let it finish and only refetch settled ones.
    const opts = {cancelRefetch: false} as const

    // The session's mount LIST (a run can add a mount).
    void queryClient.invalidateQueries(
        {queryKey: sessionMountsQueryKey(projectId, sessionId)},
        opts,
    )
    // Every mount's file listing + bodies for the project (prefix match). This covers the session
    // cwd mounts AND the artifact-scoped agent mount folded into the session drive under
    // `agent-files/`: the agent mount is keyed by ARTIFACT, not session, so a per-session loop
    // missed it — files written there stayed stale until a reload. Inactive queries just refetch on
    // next open; active ones (the open drive) refetch now (unless already fetching).
    void queryClient.invalidateQueries({queryKey: ["mounts", "files", projectId]}, opts)
    void queryClient.invalidateQueries({queryKey: ["mounts", "files-latest", projectId]}, opts)
    void queryClient.invalidateQueries({queryKey: ["mounts", "files-root", projectId]}, opts)
    void queryClient.invalidateQueries({queryKey: ["mounts", "files-dir", projectId]}, opts)
    void queryClient.invalidateQueries({queryKey: ["mounts", "file", projectId]}, opts)
    // The agent-mount lookup itself (`agentDrive` key), in case the first write just created it.
    void queryClient.invalidateQueries({queryKey: ["mounts", "agent", projectId]}, opts)
})
