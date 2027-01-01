/**
 * A file's editable draft over its content query, autosaved: each edit re-arms a timer, and
 * leaving the file (or Cmd/Ctrl+S) writes at once. Drafts are module atoms keyed by mount + path;
 * the host mounts {@link useDriveDirtyGuard} once so a tab close still warns.
 */
import {useCallback, useEffect, useRef, useState} from "react"

import {projectIdAtom} from "@agenta/shared/state"
import {atom, useAtom, useAtomValue, useSetAtom, useStore} from "jotai"
import {atomFamily} from "jotai-family"
import {queryClientAtom} from "jotai-tanstack-query"

import {
    type Mount,
    mountFileContentQueryFamily,
    mountFileContentQueryKey,
} from "@agenta/entities/session"

import {
    applyDriveDraftChange,
    commitDriveDraft,
    type DriveDraft,
    driveDraftTextToSave,
    isDriveDraftConflict,
    isDriveDraftDirty,
    receiveDriveText,
    seedDriveDraft,
} from "./driveDraft"
import {refreshMountListing, saveMountText} from "./driveWrites"

/** Idle time after the last edit before the draft writes. */
const DRIVE_AUTOSAVE_DELAY_MS = 1500
/** Above these a file opens read-only (272 KB of JS: 2.7 s to open, 260 ms per keystroke). */
export const DRIVE_CODE_EDIT_CAP = 96 * 1024
export const DRIVE_MARKDOWN_EDIT_CAP = 512 * 1024

type DriveFileLoad = "loading" | "failed" | "ready"
type DriveSaveState = "idle" | "saving" | "failed"

export interface DriveFileEditor {
    load: DriveFileLoad
    save: DriveSaveState
    /** The file changed under the edits. Autosave waits until the person types on, saves or reloads. */
    conflict: boolean
    /** Write now, after a write that runs. True: nothing is left to save. */
    flush: () => Promise<boolean>
    /** Drop the edits for the file's text (Reload, a delete, a leave without a save). */
    discard: () => void
}

const draftKey = (mountId: string, path: string) => `${mountId}:${path}`

const driveDraftAtomFamily = atomFamily((_key: string) => atom<DriveDraft | null>(null))
const hasDriveDraftAtomFamily = atomFamily((key: string) =>
    atom((get) => get(driveDraftAtomFamily(key)) !== null),
)
/** Dirty as its own atom, so the body re-renders on the flip, not per keystroke. */
const driveDraftDirtyAtomFamily = atomFamily((key: string) =>
    atom((get) => isDriveDraftDirty(get(driveDraftAtomFamily(key)))),
)
/** Keys with a draft, for the dirty guard. */
const draftKeysAtom = atom<string[]>([])

const anyDriveDraftDirtyAtom = atom((get) =>
    get(draftKeysAtom).some((key) => isDriveDraftDirty(get(driveDraftAtomFamily(key)))),
)

/** Editors holding each draft; a draft is dropped only once none does. */
const draftHolders = new Map<string, number>()

/** Drop a draft nobody holds (else a long session keeps every file it ever opened). */
const releaseDraft = (store: ReturnType<typeof useStore>, key: string) => {
    if (draftHolders.get(key)) return
    // The atom stays in its family (a new instance would re-run every effect keyed on it).
    store.set(driveDraftAtomFamily(key), null)
    store.set(draftKeysAtom, (keys) => (keys.includes(key) ? keys.filter((k) => k !== key) : keys))
}

/** The editor body's side of a draft: the text to mount and the change sink. */
export function useDriveFileDraft(mount: Mount | null, path: string) {
    const key = draftKey(mount?.id ?? "", path)
    const [draft, setDraft] = useAtom(driveDraftAtomFamily(key))
    /** `edit: false` for text the editor produced with no user input. */
    const onChange = useCallback(
        (text: string, edit = true) =>
            setDraft((d) => (d ? applyDriveDraftChange(d, text, edit) : d)),
        [setDraft],
    )
    return {
        /** Null while the file is still loading. */
        value: draft?.value ?? null,
        /** Changes only when the file gets text from outside: no edit and no save does it. */
        given: draft?.given ?? null,
        onChange,
    }
}

/** Reads a file's unsaved text at the time of the call; null when all of it is saved. */
export function useReadUnsavedText(mount: Mount | null, path: string): () => string | null {
    const store = useStore()
    const key = draftKey(mount?.id ?? "", path)
    return useCallback(() => {
        const draft = store.get(driveDraftAtomFamily(key))
        return draft && isDriveDraftDirty(draft) ? driveDraftTextToSave(draft) : null
    }, [store, key])
}

/** The file body's side: seeding, autosave and the save state (never subscribes to the text). */
export function useDriveFileEditor(
    mount: Mount | null,
    path: string,
    /** The write on leaving the file failed; the draft waits for the file to open again. */
    onLeftUnsaved?: () => void,
): DriveFileEditor {
    const mountId = mount?.id ?? ""
    const key = draftKey(mountId, path)
    const projectId = useAtomValue(projectIdAtom) ?? ""
    const queryClient = useAtomValue(queryClientAtom)
    const store = useStore()
    const query = useAtomValue(mountFileContentQueryFamily({mountId, path}))
    const draftAtom = driveDraftAtomFamily(key)
    const setDraft = useSetAtom(draftAtom)
    const drafted = useAtomValue(hasDriveDraftAtomFamily(key))
    const dirty = useAtomValue(driveDraftDirtyAtomFamily(key))
    const setKeys = useSetAtom(draftKeysAtom)
    const [save, setSave] = useState<DriveSaveState>("idle")
    const [conflict, setConflict] = useState(false)

    const fileText = typeof query.data === "string" ? query.data : null
    useEffect(() => {
        if (fileText === null) return
        setConflict(isDriveDraftConflict(store.get(draftAtom), fileText))
        setDraft((draft) => receiveDriveText(draft, fileText))
        setKeys((keys) => (keys.includes(key) ? keys : [...keys, key]))
    }, [fileText, key, store, draftAtom, setDraft, setKeys])

    const running = useRef<Promise<boolean> | null>(null)
    const flush = useCallback(async (): Promise<boolean> => {
        if (running.current) await running.current
        // Two callers can wait for one write: the second joins what the first starts.
        if (running.current) return running.current
        const current = store.get(draftAtom)
        if (!mount || !current || !isDriveDraftDirty(current)) return true
        const text = driveDraftTextToSave(current)
        const write = async () => {
            setSave("saving")
            try {
                await saveMountText({mount, path, projectId, text})
                // A read that started before the save would bring the old text back.
                const contentKey = mountFileContentQueryKey(projectId, mount.id, path)
                await queryClient.cancelQueries({queryKey: contentKey})
                setDraft((draft) => (draft ? commitDriveDraft(draft, text) : draft))
                // Previews read the content query: hand it the saved text instead of refetching.
                queryClient.setQueryData(contentKey, text)
                refreshMountListing(queryClient, projectId, {contents: false})
                setConflict(false)
                setSave("idle")
                return true
            } catch {
                setSave("failed")
                return false
            } finally {
                running.current = null
            }
        }
        running.current = write()
        return running.current
    }, [store, draftAtom, mount, path, projectId, queryClient, setDraft])
    const flushRef = useRef(flush)
    flushRef.current = flush

    const discard = useCallback(() => {
        setDraft((draft) => (fileText === null ? null : seedDriveDraft(fileText, draft)))
        setConflict(false)
        setSave("idle")
    }, [fileText, setDraft])

    // Autosave via a store subscription (no render per keystroke). A failed write and a conflict
    // wait for the next edit.
    const failedRef = useRef(false)
    failedRef.current = save === "failed"
    useEffect(() => {
        let timer: ReturnType<typeof setTimeout> | null = null
        let lastValue = store.get(draftAtom)?.value
        const arm = () => {
            if (timer) clearTimeout(timer)
            timer = setTimeout(() => void flushRef.current(), DRIVE_AUTOSAVE_DELAY_MS)
        }
        const unsub = store.sub(draftAtom, () => {
            const draft = store.get(draftAtom)
            if (!draft || draft.value === lastValue) return
            lastValue = draft.value
            // Ref-guarded: an unconditional setState would render the body per keystroke.
            if (failedRef.current) setSave("idle")
            if (isDriveDraftDirty(draft)) arm()
        })
        if (dirty && save === "idle" && !conflict) arm()
        return () => {
            unsub()
            if (timer) clearTimeout(timer)
        }
    }, [store, draftAtom, dirty, save, conflict])

    const onLeftUnsavedRef = useRef(onLeftUnsaved)
    onLeftUnsavedRef.current = onLeftUnsaved

    // Leaving the file writes a pending edit, then releases the draft. `flush` is taken at setup:
    // by cleanup time the ref already holds the next file's.
    useEffect(() => {
        const flushFile = flushRef.current
        const leftUnsaved = onLeftUnsavedRef.current
        draftHolders.set(key, (draftHolders.get(key) ?? 0) + 1)
        return () => {
            draftHolders.set(key, (draftHolders.get(key) ?? 1) - 1)
            const release = () => {
                if (!isDriveDraftDirty(store.get(draftAtom))) releaseDraft(store, key)
            }
            if (isDriveDraftDirty(store.get(draftAtom)))
                void flushFile().then((saved) => {
                    if (!saved) leftUnsaved?.()
                    release()
                })
            else release()
        }
    }, [store, draftAtom, key])

    return {
        load: drafted ? "ready" : fileText === null && !query.isPending ? "failed" : "loading",
        save,
        conflict,
        flush,
        discard,
    }
}

/** Mount once per host: warns before unload while any draft is unsaved. */
export function useDriveDirtyGuard() {
    const dirty = useAtomValue(anyDriveDraftDirtyAtom)
    useEffect(() => {
        if (!dirty) return
        const onBeforeUnload = (e: BeforeUnloadEvent) => {
            e.preventDefault()
        }
        window.addEventListener("beforeunload", onBeforeUnload)
        return () => window.removeEventListener("beforeunload", onBeforeUnload)
    }, [dirty])
}
