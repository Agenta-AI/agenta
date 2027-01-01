import {useMemo, useRef} from "react"

import {
    AGENT_FILES_DIR,
    cleanPath,
    type DriveId,
    type DroppedFile,
    fileOrigin,
    presentToolPath,
    useSessionDriveSummary,
} from "@agenta/entities/drive"
import {drivePathFromToolPath} from "@agenta/entities/session"
import {useT} from "@agenta/i18n"
import filesPaneCatalog from "@agenta/i18n/catalogs/entityUi.filesPane"
import {playgroundInspectorEnabledAtom} from "@agenta/shared/state"
import {atom, useAtom, useAtomValue} from "jotai"
import {atomFamily} from "jotai-family"

import {useDriveArtifactId, useDriveRevisionId} from "./driveSessionContext"
import {driveQuickLookAtomFamily} from "./quickLook"

/** Files dropped on the chat, by session, that wait for a folder. */
export const filesDrawerStagedAtomFamily = atomFamily((_sessionId: string) =>
    atom<DroppedFile[]>([]),
)

/**
 * The presented drive path of a request. An absolute tool path names one drive path (#6270); only
 * a relative one may match a recent file by its tail.
 */
export const resolveQuickLookPath = (
    recents: {path: string}[],
    requested: string,
    drives: readonly {slug: string}[] = [],
    homeSlug: string | null = null,
    /** The home drive is presented at the root, not under `agent-files/` (no session folder). */
    homeAtRoot = false,
): string => {
    if (requested.startsWith("/")) {
        // A presented path written absolute (`/agent-files/x`) is the drive's own, not `/etc/x`, so
        // it is checked before any sandbox root is looked for in it (#7715).
        const presented = cleanPath(requested)
        if (
            presented.startsWith(`${AGENT_FILES_DIR}/`) ||
            fileOrigin(presented, drives) === "drive"
        )
            return presented
        const resolved = drivePathFromToolPath(requested)
        if (!resolved) return recents.some((f) => f.path === presented) ? presented : requested
        // The home drive is presented under `agent-files/`, or at the root when it is the whole
        // drive. Another drive's file is never a session file.
        return presentToolPath(resolved, homeSlug, homeAtRoot ? "" : `${AGENT_FILES_DIR}/`)
    }
    // A complete drive path, or a path in a configured drive, wins over a shorter tail match.
    const presented = cleanPath(requested)
    if (recents.some((f) => f.path === presented)) return presented
    if (fileOrigin(presented, drives) === "drive") return presented
    return (
        recents.find((f) => requested.endsWith(`/${f.path}`))?.path ??
        drivePathFromToolPath(requested)?.path ??
        requested
    )
}

/** What a session's Files view shows: its drive, the asked-for path and the raw ids. */
export function useSessionDriveRequest(sessionId: string, open: boolean) {
    const t = useT(filesPaneCatalog)
    const quickLook = useAtomValue(driveQuickLookAtomFamily(sessionId))
    const [stagedFiles, onStagedChange] = useAtom(filesDrawerStagedAtomFamily(sessionId))
    const artifactId = useDriveArtifactId()
    const revisionId = useDriveRevisionId()
    // Closed, it loads nothing.
    const drive = useSessionDriveSummary(
        open ? sessionId : "",
        open ? (artifactId ?? undefined) : undefined,
        open ? (revisionId ?? undefined) : undefined,
    )

    // Every opener writes a fresh request, so the same path clicked twice still re-opens.
    const requestSeq = useRef(0)
    const initialPathSeq = useMemo(() => (requestSeq.current += 1), [quickLook])
    const {recents, driveEntries, homeSlug, homeAtRoot} = drive
    const initialPath = useMemo(() => {
        if (!quickLook) return null
        // An empty path is the root itself.
        if (!quickLook.path || quickLook.exact) return quickLook.path
        return resolveQuickLookPath(recents, quickLook.path, driveEntries, homeSlug, homeAtRoot)
    }, [quickLook, recents, driveEntries, homeSlug, homeAtRoot])

    // Raw ids are for debugging, so they show only with the inspector on.
    const inspector = useAtomValue(playgroundInspectorEnabledAtom)
    const mountId = drive.mount?.id
    const driveIds: DriveId[] = inspector
        ? [
              ...(mountId
                  ? [{key: "mount", label: t("entityUi.filesPane.driveId"), value: mountId}]
                  : []),
              {key: "owner", label: t("entityUi.filesPane.sessionId"), value: sessionId},
          ]
        : []

    return {
        drive,
        initialPath,
        initialPathSeq,
        folderHint: quickLook?.folder ? initialPath : null,
        driveIds,
        stagedFiles,
        onStagedChange,
    }
}
