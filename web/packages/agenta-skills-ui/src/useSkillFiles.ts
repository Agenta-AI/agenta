import {useCallback, useRef, useState} from "react"

import type {SkillFile} from "@agenta/skills"

import type {SkillDraft} from "./skillDraft"

/** The open file of a skill, and writes that read the latest draft: two quick edits both land. */
export function useSkillFiles(draft: SkillDraft, onChange: (next: SkillDraft) => void) {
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
    /** A file moved (`to`) or went away (null): the open file follows it. */
    const moved = useCallback(
        (from: string, to: string | null) => setOpenPath((open) => (open === from ? to : open)),
        [],
    )
    const current = draft.files.find((file) => file.path === openPath) ?? null
    const setContent = useCallback(
        (content: string) =>
            updateFiles((files) =>
                files.map((file) => (file.path === openPath ? {...file, content} : file)),
            ),
        [openPath, updateFiles],
    )
    return {current, setOpenPath, set, updateFiles, setAllowExecutable, moved, setContent}
}

export type SkillFilesState = ReturnType<typeof useSkillFiles>
