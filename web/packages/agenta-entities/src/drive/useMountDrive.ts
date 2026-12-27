import {useMemo} from "react"

import {useAtomValue, useSetAtom} from "jotai"

import {
    latestMountFilesQueryFamily,
    retryFailedMountDirsAtom,
    type Mount,
    type MountFile,
} from "@agenta/entities/session"

import {cleanPath} from "./driveTree"
import {type ResolvedMountPath, type SessionDriveData} from "./useSessionDrive"

const NO_FILES: MountFile[] = []

/** One drive as the whole tree, at the root: every path is a path inside the mount. */
export const mountDriveResolver =
    (mount: Mount | null) =>
    (path: string): ResolvedMountPath | null =>
        mount ? {mount, path: cleanPath(path)} : null

/**
 * The file viewer's data for one drive on its own page: the drive at the root, the same shape
 * `useSessionDrive` gives a home drive with no session folder. The explorer loads each folder on
 * demand, so this reads only the drive's bounded file count.
 */
export function useMountDrive(mount: Mount | null): SessionDriveData {
    const count = useAtomValue(latestMountFilesQueryFamily({mountId: mount?.id ?? "", limit: 0}))
    const retryFailedDirs = useSetAtom(retryFailedMountDirsAtom)
    return useMemo(() => {
        const inPlay = Boolean(mount)
        const fileCount = count.data?.total ?? 0
        const errored = inPlay && !count.isPending && (count.data === null || count.isError)
        return {
            mount,
            files: NO_FILES,
            fileCount,
            fileCountCapped: Boolean(count.data?.totalCapped),
            totalSize: 0,
            recents: NO_FILES,
            lastTouchedAt: null,
            summary: "",
            isLoading: inPlay && count.data === undefined && !count.isError,
            isFetching: count.isFetching,
            errored,
            retry: () => {
                retryFailedDirs()
                void count.refetch()
            },
            resolveMount: mountDriveResolver(mount),
            homeAtRoot: true,
        }
    }, [mount, count, retryFailedDirs])
}
