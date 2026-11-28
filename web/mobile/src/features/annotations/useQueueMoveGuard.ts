import {useCallback, useState} from "react"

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
    /** A save of this item runs: a move waits for it, and the dialog does not start a second. */
    busy: boolean
    save: () => Promise<boolean>
}) => {
    const [pending, setPending] = useState<{go: () => void} | null>(null)
    const [saving, setSaving] = useState(false)
    const autoNext = useAtomValue(annotationSessionController.selectors.focusAutoNext())
    const setAutoNext = useSetAtom(annotationSessionController.actions.setFocusAutoNext)
    const resetEdits = useSetAtom(annotationFormController.actions.resetEdits)

    const beforeMove = useCallback(
        (go: () => void) => {
            if (busy) return
            if (dirty) setPending({go})
            else go()
        },
        [busy, dirty],
    )
    const askBeforeLeaving = useCallback(
        (request: {onOk: () => void | Promise<void>}) =>
            setPending({go: () => void request.onOk()}),
        [],
    )
    // The dialog asks its own question, so the route guard's title and message are not shown.
    useUnsavedGuard({dirty, confirm: askBeforeLeaving, title: "", message: ""})
    useTabCloseWarning(() => dirty)

    const onSave = async () => {
        if (saving || busy) return
        const go = pending?.go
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
            saving,
            onSave: () => void onSave(),
            onKeep: () => setPending(null),
            onDiscard: () => {
                const go = pending?.go
                resetEdits(scenarioId)
                setPending(null)
                go?.()
            },
        },
    }
}
