import {useCallback, useEffect, useRef, useState} from "react"

import {useT} from "@agenta/i18n"
import skillsEditorCatalog from "@agenta/i18n/catalogs/skills.editor"
import type {SkillFile} from "@agenta/skills"
import {usePaneFeatures, usePaneToast} from "@agenta/ui/pane"

import {baseOf, type SkillDraft} from "./skillDraft"

/** The open file of a skill, and writes that read the latest draft: two quick edits both land. */
export function useSkillFiles(draft: SkillDraft, onChange: (next: SkillDraft) => void) {
    const t = useT(skillsEditorCatalog)
    const toast = usePaneToast()
    const {undoRemove} = usePaneFeatures()
    const [openPath, setOpenPath] = useState<string | null>(null)
    const latest = useRef(draft)
    latest.current = draft
    const onChangeRef = useRef(onChange)
    onChangeRef.current = onChange
    const set = useCallback((patch: Partial<SkillDraft>) => {
        const next = {...latest.current, ...patch}
        latest.current = next
        onChangeRef.current(next)
    }, [])
    const updateFiles = useCallback(
        (update: (files: SkillFile[]) => SkillFile[]) => set({files: update(latest.current.files)}),
        [set],
    )
    const setAllowExecutable = useCallback(
        (allowExecutable: boolean) => set({allowExecutable}),
        [set],
    )
    /** A file moved, and the open file follows it. */
    const move = useCallback(
        (from: string, to: string) => {
            updateFiles((files) =>
                files.map((file) => (file.path === from ? {...file, path: to} : file)),
            )
            setOpenPath((open) => (open === from ? to : open))
        },
        [updateFiles],
    )
    // Undo writes into this editor's draft, so its toasts go with the editor, not with the panel.
    const undoToasts = useRef(new Set<string>())
    useEffect(() => {
        const ids = undoToasts.current
        return () => ids.forEach((id) => toast.dismiss(id))
    }, [toast])
    const remove = useCallback(
        (path: string) => {
            const index = latest.current.files.findIndex((file) => file.path === path)
            const removed = latest.current.files[index]
            if (!removed) return
            updateFiles((files) => files.filter((file) => file.path !== path))
            setOpenPath((open) => (open === path ? null : open))
            if (!undoRemove) return
            const undo = () =>
                updateFiles((files) =>
                    files.some((file) => file.path === path)
                        ? files
                        : [...files.slice(0, index), removed, ...files.slice(index)],
                )
            undoToasts.current.add(
                toast.show({
                    kind: "success",
                    text: t("skills.editor.removed", {name: baseOf(path)}),
                    action: {label: t("skills.editor.undo"), onSelect: undo},
                }),
            )
        },
        [t, toast, undoRemove, updateFiles],
    )
    const current = draft.files.find((file) => file.path === openPath) ?? null
    const setContent = useCallback(
        (content: string) =>
            updateFiles((files) =>
                files.map((file) => (file.path === openPath ? {...file, content} : file)),
            ),
        [openPath, updateFiles],
    )
    return {current, setOpenPath, set, updateFiles, setAllowExecutable, move, remove, setContent}
}

export type SkillFilesState = ReturnType<typeof useSkillFiles>
