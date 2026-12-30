import {useCallback, useEffect, useRef, useState} from "react"

import {projectIdAtom} from "@agenta/shared/state"
import {useAtomValue} from "jotai"
import {queryClientAtom} from "jotai-tanstack-query"

import {type Mount} from "@agenta/entities/session"

import {uploadMountFile} from "./driveMedia"
import {joinPath} from "./driveTreeView"
import {refreshMountListing} from "./driveWrites"
import {type DroppedFile} from "./dropEntries"

/**
 * Uploads files INTO a mount from the Files drawer (writing to the agent's working files), with
 * per-item progress and retry — distinct from delivering a composer attachment to the model, which
 * is held on the reference contract. Reuses `driveMedia.uploadMountFile` for the transport.
 *
 * A finished upload invalidates the mount's file queries (host-agnostic: keyed on project + mount,
 * so it refreshes the open directory whether the host is a session or the config panel).
 */

/** How many files upload at once (a dropped folder can queue far more than that). */
const MAX_CONCURRENT_UPLOADS = 4

/** Stable identity for a picked file — so a re-drop, or staging then dropping the same file, is
 * recognised as the SAME upload and never duplicated. Keyed on the relative path, not the bare name,
 * so same-named files from two subfolders of a dropped directory stay distinct. */
export const fileKey = (f: DroppedFile): string =>
    `${f.relativePath}::${f.file.size}::${f.file.lastModified}`

/** Where one upload is. "done" holds its place until the listing carries the real file. */
export type MountUploadState =
    | {kind: "waiting"}
    | {kind: "uploading"; percent: number}
    | {kind: "done"}
    | {kind: "failed"; message: string}

export interface MountUploadItem {
    id: string
    /** Stable file identity (see fileKey) — lets a host reconcile staged files against in-flight ones. */
    key: string
    name: string
    /** Destination path relative to `destFolder` — nested for a file from a dropped folder. */
    relativePath: string
    size: number
    state: MountUploadState
    /** Mount-relative destination folder (transport). */
    destFolder: string
    /** Drive-root-relative destination folder ("" = root) — where the item slots into the tree/grid. */
    presentedFolder: string
}

/** Where an upload lands: the resolved mount (cwd or the folded agent-files mount) + folder. */
interface MountUploadTarget {
    mount: Mount
    /** Mount-relative folder ("" = root) — the transport path. */
    destFolder: string
    /** Drive-root-relative folder the user chose — for placing the item in the tree/grid. */
    presentedFolder: string
}

interface MountUpload {
    items: MountUploadItem[]
    upload: (files: DroppedFile[], target: MountUploadTarget) => void
    retry: (id: string) => void
    dismiss: (id: string) => void
}

/** `onUploaded` gets the presented paths of a batch once its last file settled. */
export function useMountUpload(onUploaded?: (paths: string[]) => void): MountUpload {
    const projectId = useAtomValue(projectIdAtom)
    const queryClient = useAtomValue(queryClientAtom)
    const [items, setItems] = useState<MountUploadItem[]>([])
    // Held in a ref so a fresh callback identity never re-creates `run` (and with it the pump).
    const onUploadedRef = useRef(onUploaded)
    onUploadedRef.current = onUploaded

    // Per-item inputs kept for retry, plus abort controllers for cleanup.
    const sources = useRef(new Map<string, {dropped: DroppedFile; target: MountUploadTarget}>())
    const controllers = useRef(new Map<string, AbortController>())
    // A dropped folder can hold hundreds of files, so runs are gated: ids wait here until a slot frees.
    const waiting = useRef<string[]>([])
    const running = useRef(0)
    /** Landed files of the running batch, by item id. */
    const landed = useRef(new Map<string, string>())
    const pumpRef = useRef<() => void>(() => undefined)

    const patch = useCallback((id: string, state: MountUploadState) => {
        setItems((prev) => prev.map((it) => (it.id === id ? {...it, state} : it)))
    }, [])

    const refreshListing = useCallback(
        () => refreshMountListing(queryClient, projectId ?? ""),
        [queryClient, projectId],
    )

    // One listing refresh for a batch: a refresh for each file would cancel the one before it.
    const settle = useCallback(() => {
        running.current = Math.max(0, running.current - 1)
        pumpRef.current()
        if (running.current > 0 || !landed.current.size) return
        const batch = new Map(landed.current)
        landed.current.clear()
        void refreshListing().then(() =>
            setItems((prev) => prev.filter((it) => !batch.has(it.id))),
        )
        onUploadedRef.current?.([...batch.values()])
    }, [refreshListing])

    const run = useCallback(
        (id: string) => {
            const src = sources.current.get(id)
            if (!src) return
            controllers.current.get(id)?.abort()
            const controller = new AbortController()
            controllers.current.set(id, controller)
            patch(id, {kind: "uploading", percent: 0})
            uploadMountFile({
                mountId: src.target.mount.id ?? "",
                destFolder: src.target.destFolder,
                file: src.dropped.file,
                destName: src.dropped.relativePath,
                projectId,
                onProgress: (percent) => patch(id, {kind: "uploading", percent}),
                signal: controller.signal,
            })
                .then(() => {
                    if (controller.signal.aborted) return
                    controllers.current.delete(id)
                    // The entry stays until the listing carries the real file.
                    patch(id, {kind: "done"})
                    sources.current.delete(id)
                    landed.current.set(
                        id,
                        joinPath(src.target.presentedFolder, src.dropped.relativePath),
                    )
                })
                .catch((e: unknown) => {
                    if (controller.signal.aborted) return
                    controllers.current.delete(id)
                    patch(id, {
                        kind: "failed",
                        message: e instanceof Error ? e.message : "Upload failed",
                    })
                })
                .finally(settle)
        },
        [projectId, patch, settle],
    )

    // Start queued uploads up to the concurrency limit; ids dismissed while waiting are skipped.
    const pump = useCallback(() => {
        while (running.current < MAX_CONCURRENT_UPLOADS && waiting.current.length) {
            const id = waiting.current.shift() as string
            if (!sources.current.has(id)) continue
            running.current += 1
            run(id)
        }
    }, [run])
    // `run` settles asynchronously and pumps the queue again, so it reaches pump through a ref.
    useEffect(() => {
        pumpRef.current = pump
    }, [pump])

    const enqueue = useCallback(
        (id: string) => {
            waiting.current.push(id)
            pump()
        },
        [pump],
    )

    const upload = useCallback(
        (files: DroppedFile[], target: MountUploadTarget) => {
            // Skip files already in flight (same key) so a re-drop, or a drop of a file that's also
            // staged, can't create a second upload item for the same file.
            const inFlight = new Set(
                Array.from(sources.current.values()).map((s) => fileKey(s.dropped)),
            )
            const fresh = files.filter((f) => !inFlight.has(fileKey(f)))
            if (!fresh.length) return
            const started: MountUploadItem[] = []
            fresh.forEach((dropped, i) => {
                const {file, relativePath} = dropped
                const id = `${Date.now()}-${i}-${relativePath}`
                sources.current.set(id, {dropped, target})
                started.push({
                    id,
                    key: fileKey(dropped),
                    name: file.name,
                    relativePath,
                    size: file.size,
                    state: {kind: "waiting"},
                    destFolder: target.destFolder,
                    presentedFolder: target.presentedFolder,
                })
            })
            setItems((prev) => [...prev, ...started])
            started.forEach((it) => enqueue(it.id))
        },
        [enqueue],
    )

    const retry = useCallback(
        (id: string) => {
            patch(id, {kind: "waiting"})
            enqueue(id)
        },
        [patch, enqueue],
    )
    const dismiss = useCallback((id: string) => {
        controllers.current.get(id)?.abort()
        controllers.current.delete(id)
        sources.current.delete(id)
        setItems((prev) => prev.filter((it) => it.id !== id))
    }, [])

    useEffect(() => {
        const map = controllers.current
        return () => map.forEach((c) => c.abort())
    }, [])

    return {items, upload, retry, dismiss}
}
