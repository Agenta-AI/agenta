import {useCallback, useMemo, useState} from "react"

import {COMPACT_WINDOW_QUERY, useWindowMatch} from "@agenta/ui/hooks"
import {useSystemBack} from "@agenta/ui/view-stack"
import {useAtom} from "jotai"

import {builderAskOpenAtom} from "./askPane"
import {subjectKey, type BuilderSubject} from "./pageContext"
import {useAskPaneState} from "./useAskPaneState"

/** Ask Builder on a page about `subject`: open per subject, so it shows again when its page does. */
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
        (next: boolean) => setOpenKey((current) => (next ? key : current === key ? null : current)),
        [key, setOpenKey],
    )
    // Only an open from the button or menu row takes the focus (FORM-03).
    const [clicked, setClicked] = useState(false)
    const {viewsRef, close, onOpenChange, toggle: togglePane} = useAskPaneState(open, setOpen)
    const toggle = useCallback(() => {
        setClicked(true)
        togglePane()
    }, [togglePane])
    // On a compact window the pane covers the page: Back closes it (LAYOUT-06).
    const compact = useWindowMatch(COMPACT_WINDOW_QUERY)
    useSystemBack(compact && open ? 1 : 0, "panel", close)
    return {
        open,
        toggle,
        pane: {
            open,
            onOpenChange,
            viewsRef,
            subject: stable,
            workspaceId,
            projectId,
            autoFocus: clicked,
        },
    }
}
