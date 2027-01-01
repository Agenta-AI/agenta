import {useCallback, useEffect, useRef, useState} from "react"

import {projectIdAtom} from "@agenta/shared/state"
import {useAtomValue} from "jotai"
import {queryClientAtom} from "jotai-tanstack-query"

import {type Mount} from "@agenta/entities/session"

import {uploadMountFile} from "./driveMedia"
import {joinPath} from "./driveTreeView"
import {refreshMountListing} from "./driveWrites"
import {type DroppedFile} from "./dropEntries"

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
    /** Destination path relative to `destFolder` — nested for a file from a dropped folder. */
    relativePath: string
    size: number
    state: MountUploadState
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

/** Uploads with progress and retry. `onUploaded` gets the presented paths of a settled batch. */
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
    const failed = useRef(new Set<string>())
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
        void refreshListing().then(() => setItems((prev) => prev.filter((it) => !batch.has(it.id))))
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
                    failed.current.add(id)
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

    const retry = useCallback(
        (id: string) => {
            failed.current.delete(id)
            patch(id, {kind: "waiting"})
            enqueue(id)
        },
        [patch, enqueue],
    )

    const dismiss = useCallback((id: string) => {
        controllers.current.get(id)?.abort()
        controllers.current.delete(id)
        sources.current.delete(id)
        failed.current.delete(id)
        setItems((prev) => prev.filter((it) => it.id !== id))
    }, [])

    const upload = useCallback(
        (files: DroppedFile[], target: MountUploadTarget) => {
            // A file and its folder are one upload; dropped again after a failure, it retries.
            const placed = (f: DroppedFile, folder: string) => `${folder}::${fileKey(f)}`
            const held = new Map(
                [...sources.current].map(([id, s]) => [
                    placed(s.dropped, s.target.presentedFolder),
                    id,
                ]),
            )
            const fresh: DroppedFile[] = []
            for (const file of files) {
                const id = held.get(placed(file, target.presentedFolder))
                if (id === undefined) fresh.push(file)
                else if (failed.current.has(id)) retry(id)
            }
            if (!fresh.length) return
            // A new version of a file that failed takes its place.
            const places = new Set(fresh.map((f) => `${target.presentedFolder}::${f.relativePath}`))
            for (const id of [...failed.current]) {
                const source = sources.current.get(id)
                const at = `${source?.target.presentedFolder}::${source?.dropped.relativePath}`
                if (places.has(at)) dismiss(id)
            }
            const started: MountUploadItem[] = []
            fresh.forEach((dropped, i) => {
                const {file, relativePath} = dropped
                const id = `${Date.now()}-${i}-${relativePath}`
                sources.current.set(id, {dropped, target})
                started.push({
                    id,
                    key: fileKey(dropped),
                    relativePath,
                    size: file.size,
                    state: {kind: "waiting"},
                    presentedFolder: target.presentedFolder,
                })
            })
            setItems((prev) => [...prev, ...started])
            started.forEach((it) => enqueue(it.id))
        },
        [enqueue, retry, dismiss],
    )

    useEffect(() => {
        const map = controllers.current
        return () => map.forEach((c) => c.abort())
    }, [])

    return {items, upload, retry, dismiss}
}
