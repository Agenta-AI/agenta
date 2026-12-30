/** Toasts each finished upload batch, and turns on the filter that would hide its files. */
import {useCallback, useEffect, useRef, useState} from "react"

import {isHiddenPath, nameOf, parentOf} from "@agenta/entities/drive"
import {type MountFile} from "@agenta/entities/session"
import {createT} from "@agenta/i18n"
import driveBrowserCatalog from "@agenta/i18n/catalogs/entityUi.driveBrowser"
import {usePaneToast} from "@agenta/ui/pane"

/** From the landing: a file still absent then counts as git-ignored, and a batch is dropped later. */
const SETTLE_MS = 1500
const GIVE_UP_MS = 6000

// The toasts fire from effects and timers, outside render.
const tNow = createT(driveBrowserCatalog)

const label = (paths: string[]): string => {
    if (paths.length === 1)
        return tNow("entityUi.driveBrowser.uploadedName", {name: nameOf(paths[0])})
    const folders = new Set(paths.map(parentOf))
    const [folder] = folders
    return folders.size === 1 && folder
        ? tNow("entityUi.driveBrowser.uploadedFilesTo", {
              count: paths.length,
              name: nameOf(folder),
          })
        : tNow("entityUi.driveBrowser.uploadedFiles", {count: paths.length})
}

/** One toasted group of uploads, watched until its files show up in the listing. */
export interface UploadBatch {
    key: string
    /** Presented (drive-root-relative) paths — the same space the tree's files live in. */
    paths: string[]
    at: number
    /** The destination listing was seen refetching — the batch's cue that a verdict is meaningful. */
    sawFetch: boolean
}

/** `filtered`: only the gitignore filter can hide it. `unresolved`: no listing settled in time. */
export type BatchVerdict = "confirmed" | "filtered" | "waiting" | "unresolved"

/** The rule for one batch. `sawFetch`, or its age, tells that the listing is newer than the upload. */
export function ruleOnBatch({
    batch,
    seen,
    loadedDirs,
    fetchingDirs,
    now,
}: {
    batch: UploadBatch
    /** Paths currently in the listing. */
    seen: ReadonlySet<string>
    loadedDirs: ReadonlySet<string>
    fetchingDirs: ReadonlySet<string>
    now: number
}): {verdict: BatchVerdict; sawFetch: boolean} {
    const missing = batch.paths.filter((p) => !seen.has(p))
    if (!missing.length) return {verdict: "confirmed", sawFetch: batch.sawFetch}
    const dirs = [...new Set(missing.map(parentOf))]
    const sawFetch = batch.sawFetch || dirs.some((d) => fetchingDirs.has(d))
    const age = now - batch.at
    const settled =
        dirs.every((d) => loadedDirs.has(d) && !fetchingDirs.has(d)) &&
        (sawFetch || age >= SETTLE_MS)
    if (settled) return {verdict: "filtered", sawFetch}
    if (age >= GIVE_UP_MS) return {verdict: "unresolved", sawFetch}
    return {verdict: "waiting", sawFetch}
}

export function useUploadReveal({
    files,
    loadedDirs,
    fetchingDirs,
    inGitScope,
    showHidden,
    setShowHidden,
    showGitignored,
    setShowGitignored,
}: {
    /** Raw lazy-tree files (pre hidden/origin filtering) — presence here means "the listing has it". */
    files: MountFile[]
    loadedDirs: Set<string>
    fetchingDirs: Set<string>
    inGitScope: boolean
    showHidden: boolean
    setShowHidden: (next: boolean) => void
    showGitignored: boolean
    setShowGitignored: (next: boolean) => void
}) {
    const {show} = usePaneToast()
    const [batches, setBatches] = useState<UploadBatch[]>([])
    const seq = useRef(0)

    /** Call when the writes of a batch have landed, with their presented paths. */
    const onUploaded = useCallback(
        (paths: string[]) => {
            // Hidden-ness is knowable now, so reveal before the toast and say so in it.
            const revealHidden = !showHidden && paths.some(isHiddenPath)
            if (revealHidden) setShowHidden(true)
            const key = `drive-upload-${(seq.current += 1)}`
            show({
                id: key,
                kind: "success",
                text: revealHidden
                    ? `${label(paths)} ${tNow("entityUi.driveBrowser.hiddenNowShown")}`
                    : label(paths),
            })
            setBatches((prev) => [...prev, {key, paths, at: Date.now(), sawFetch: false}])
        },
        [show, showHidden, setShowHidden],
    )

    // Batches age out on their own schedule, so drive the re-check off a ticker that runs ONLY while
    // something is being watched.
    const [ticks, tick] = useState(0)
    useEffect(() => {
        if (!batches.length) return
        const id = window.setInterval(() => tick((n) => n + 1), 400)
        return () => window.clearInterval(id)
    }, [batches.length])

    useEffect(() => {
        void ticks // re-check on every tick: the settle/give-up rulings below are age-based
        if (!batches.length) return
        const seen = new Set(files.map((f) => f.path))
        const now = Date.now()
        let revealed = false
        const next: UploadBatch[] = []
        for (const batch of batches) {
            const {verdict, sawFetch} = ruleOnBatch({batch, seen, loadedDirs, fetchingDirs, now})
            if (verdict === "filtered" && inGitScope && !showGitignored) {
                revealed = true
                show({
                    id: batch.key,
                    kind: "success",
                    text: `${label(batch.paths)} ${tNow("entityUi.driveBrowser.ignoredNowShown")}`,
                })
            }
            if (verdict !== "waiting") continue
            next.push(sawFetch === batch.sawFetch ? batch : {...batch, sawFetch})
        }
        if (revealed) setShowGitignored(true)
        if (next.length !== batches.length || next.some((b, i) => b !== batches[i]))
            setBatches(next)
    }, [
        ticks,
        batches,
        files,
        loadedDirs,
        fetchingDirs,
        inGitScope,
        showGitignored,
        setShowGitignored,
        show,
    ])

    return onUploaded
}
