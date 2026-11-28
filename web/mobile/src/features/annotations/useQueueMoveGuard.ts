import {useCallback, useEffect, useRef, useState} from "react"

import {annotationFormController, annotationSessionController} from "@agenta/annotation"
import {useAtomValue, useSetAtom} from "jotai"

import {useUnsavedGuard} from "@/features/automations/useUnsavedGuard"
import {useTabCloseWarning} from "@/lib/useTabCloseWarning"

/**
 * Stops a move to another item, or a move off the page, while the item has unsaved annotation
 * values, and waits for the reader: Save, Discard changes or Keep editing (the dialog of the test
 * case drawer). A tab close or a reload gets the browser's own warning.
 *
 * Save does what the item's own button does ("Mark completed and next" marks a new item
 * completed, "Update" saves a completed one), then goes where the reader asked, not to the next
 * item that needs review. A failed save stays and shows the save error.
 *
 * While a save of the item runs, every move (another item, another tab, another page) is
 * ignored: the save opens the next item itself when it ends, and a Discard could not take back
 * values already sent.
 */
export const useQueueMoveGuard = ({
    scenarioId,
    dirty,
    busy,
    save,
}: {
    scenarioId: string
    /** Values a save would keep: a change on a completed item, a filled change on a new one. */
    dirty: boolean
    /** A save of this item runs: moves are ignored and the dialog's buttons are off. */
    busy: boolean
    save: () => Promise<boolean>
}) => {
    const [pending, setPending] = useState<{go: () => void} | null>(null)
    const [saving, setSaving] = useState(false)
    const autoNext = useAtomValue(annotationSessionController.selectors.focusAutoNext())
    const setAutoNext = useSetAtom(annotationSessionController.actions.setFocusAutoNext)
    const resetEdits = useSetAtom(annotationFormController.actions.resetEdits)
    const blocked = saving || busy
    const blockedRef = useRef(blocked)
    blockedRef.current = blocked
    // A question about one item never applies to the next (a save that opens it, for one).
    useEffect(() => setPending(null), [scenarioId])

    const beforeMove = useCallback(
        (go: () => void) => {
            if (blocked) return
            if (dirty) setPending({go})
            else go()
        },
        [blocked, dirty],
    )
    // The route change is already stopped here; during a save it is dropped with no question.
    const askBeforeLeaving = useCallback((request: {onOk: () => void | Promise<void>}) => {
        if (!blockedRef.current) setPending({go: () => void request.onOk()})
    }, [])
    // The dialog asks its own question, so the route guard's title and message are not shown.
    useUnsavedGuard({dirty: dirty || blocked, confirm: askBeforeLeaving, title: "", message: ""})
    useTabCloseWarning(() => dirty || blockedRef.current)

    const onSave = async () => {
        if (blocked) return
        const go = pending?.go
        // Nothing left to save (the item's own save ended meanwhile): just go.
        if (!dirty) {
            setPending(null)
            go?.()
            return
        }
        setSaving(true)
        // The save must not open the next item itself: the reader picked where to go.
        setAutoNext(false)
        try {
            if (!(await save())) return
            go?.()
        } finally {
            setAutoNext(autoNext)
            setSaving(false)
            setPending(null)
        }
    }

    return {
        beforeMove,
        dialog: {
            open: pending !== null,
            saving: blocked,
            onSave: () => void onSave(),
            onKeep: () => setPending(null),
            onDiscard: () => {
                if (blocked) return
                const go = pending?.go
                resetEdits(scenarioId)
                setPending(null)
                go?.()
            },
        },
    }
}
