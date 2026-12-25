import {useCallback, useLayoutEffect, useRef, useState, type RefObject} from "react"

import {createT} from "@agenta/i18n"
import sessionsRowsCatalog from "@agenta/i18n/catalogs/sessions.rows"
import {message} from "@agenta/ui/app-message"

const tNow = createT(sessionsRowsCatalog)

export interface InlineRenameOptions {
    /** The name as it stands, used to seed the draft and to skip a no-op commit. */
    current: string | null | undefined
    /** Persists the new name. `false` surfaces an error and leaves the row alone. */
    onCommit: (name: string) => Promise<boolean>
    /** What a failed commit says; null when `onCommit` reports its own failure. */
    errorText?: string | null
    /** Let a blank draft commit — for a field that can be cleared, like a description. */
    allowEmpty?: boolean
    /** The control that starts the rename. It gets the focus back when a key ends it. */
    returnFocusRef: RefObject<HTMLElement | null>
}

export interface InlineRename {
    renaming: boolean
    draft: string
    setDraft: (value: string) => void
    /** Enter the editing state, seeded from `current`. */
    start: () => void
    /** Save, unless the draft is blank or unchanged. Safe to call twice — blur then Enter. */
    commit: () => Promise<void>
    /** Leave without saving. */
    cancel: () => void
}

/**
 * The rename-in-place state machine, shared by every surface that lists sessions.
 *
 * Extracted from the nav rail so the sessions page and the mobile list can rename the same way
 * rather than each reimplementing it — and so the modal none of them needed can go. Commit is
 * guarded by a ref, not by state: blur fires before keydown, so Enter would otherwise save a
 * second time against a row that has already left the editing state.
 */
export const useInlineRename = ({
    current,
    onCommit,
    errorText = tNow("sessions.rows.renameFailed"),
    allowEmpty = false,
    returnFocusRef,
}: InlineRenameOptions): InlineRename => {
    const [renaming, setRenaming] = useState(false)
    const [draft, setDraft] = useState("")
    const committedRef = useRef(false)

    // After the commit: the field may have stood in the control's place.
    const endedByKeyRef = useRef(false)
    useLayoutEffect(() => {
        if (renaming || !endedByKeyRef.current) return
        endedByKeyRef.current = false
        returnFocusRef.current?.focus({preventScroll: true})
    }, [renaming, returnFocusRef])
    const leave = useCallback(() => {
        committedRef.current = true
        // A blur has already taken the focus off the field.
        endedByKeyRef.current = document.activeElement !== document.body
        setRenaming(false)
    }, [])

    const start = useCallback(() => {
        committedRef.current = false
        setDraft(current ?? "")
        setRenaming(true)
    }, [current])

    const commit = useCallback(async () => {
        if (committedRef.current) return
        leave()
        const name = draft.trim()
        if ((!name && !allowEmpty) || name === (current ?? "")) return
        if (!(await onCommit(name)) && errorText) message.error(errorText)
    }, [allowEmpty, current, draft, errorText, leave, onCommit])

    return {renaming, draft, setDraft, start, commit, cancel: leave}
}
