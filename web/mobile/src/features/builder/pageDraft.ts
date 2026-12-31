import {useEffect} from "react"

import {atom, useSetAtom} from "jotai"

/** The page under the Ask Builder pane has edits that are not saved (a skill or automation form). */
export const pageDraftDirtyAtom = atom(false)

/** Tells the builder whether the calling page has unsaved edits, while it is mounted. */
export const usePublishPageDraft = (dirty: boolean) => {
    const setDirty = useSetAtom(pageDraftDirtyAtom)
    useEffect(() => {
        setDirty(dirty)
        return () => setDirty(false)
    }, [dirty, setDirty])
}
