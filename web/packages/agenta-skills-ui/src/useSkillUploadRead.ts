import {useCallback, useRef, useState} from "react"

import {readUploadedSkill, type SkillUpload} from "@agenta/entity-ui/drill-in"
import {useT} from "@agenta/i18n"
import skillsEditorCatalog from "@agenta/i18n/catalogs/skills.editor"

/** An upload that is being read; `name` says which ("triage.zip"). */
export interface PendingSkillUpload {
    name: string
    upload: Promise<SkillUpload>
}

export type SkillUploadRead =
    | {kind: "idle"}
    | {kind: "reading"; name: string}
    | {kind: "ready"; name: string; upload: SkillUpload}
    | {kind: "failed"; reason: string}

/** Starts to read a pick or a drop. A drop must be read inside its event. */
export const startSkillUpload = (source: File[] | DataTransfer): PendingSkillUpload => ({
    name: (Array.isArray(source) ? source : source.files)[0]?.name ?? "",
    upload: readUploadedSkill(source),
})

/** The one reader of uploads: a new skill, and an upload into an open one. Only the last pick counts. */
export function useSkillUploadRead() {
    const t = useT(skillsEditorCatalog)
    const [read, setRead] = useState<SkillUploadRead>({kind: "idle"})
    const run = useRef(0)
    /** The upload; null when it cannot be read, or when a later pick or a clear took over. */
    const start = useCallback(
        async ({name, upload}: PendingSkillUpload): Promise<SkillUpload | null> => {
            const id = ++run.current
            const settle = (next: SkillUploadRead) => {
                if (id !== run.current) return false
                setRead(next)
                return true
            }
            setRead({kind: "reading", name})
            try {
                const result = await upload
                return settle({kind: "ready", name, upload: result}) ? result : null
            } catch {
                settle({kind: "failed", reason: t("skills.editor.readUploadFailed")})
                return null
            }
        },
        [t],
    )
    const clear = useCallback(() => {
        run.current += 1
        setRead({kind: "idle"})
    }, [])
    const fail = useCallback((reason: string) => setRead({kind: "failed", reason}), [])
    return {read, start, clear, fail}
}
