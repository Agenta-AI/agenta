import {useCallback, useMemo} from "react"

import {useAtom} from "jotai"

import {builderAskOpenAtom} from "./askPane"
import {subjectKey, type BuilderSubject} from "./pageContext"

/**
 * The Ask Builder state of a page about `subject`: whether its pane is open, a toggle for the
 * button or menu row, and the props of its `BuilderAskPane`. The state outlives a remount (the
 * title row moves at `lg`), not the page: another subject reads closed.
 */
export const useAskBuilder = (subject: BuilderSubject, workspaceId: string, projectId: string) => {
    const subjectId = subjectKey(subject)
    // Per project: a list subject ("skills") has the same key in every project.
    const key = `${projectId}:${subjectId}`
    const name = "name" in subject ? subject.name : ""
    // Kept by value: the page rebuilds the subject object on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    const stable = useMemo(() => subject, [key, name])
    const [openKey, setOpenKey] = useAtom(builderAskOpenAtom)
    const open = openKey === key
    const setOpen = useCallback(
        (next: boolean) =>
            setOpenKey((current) => (next ? key : current === key ? null : current)),
        [key, setOpenKey],
    )
    const toggle = useCallback(() => setOpen(!open), [open, setOpen])
    return {
        open,
        toggle,
        pane: {open, onOpenChange: setOpen, subject: stable, workspaceId, projectId},
    }
}
