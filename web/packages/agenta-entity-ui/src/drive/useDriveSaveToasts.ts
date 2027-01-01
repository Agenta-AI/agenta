import {useCallback, useEffect, useRef} from "react"

import type {DriveFileEditor} from "@agenta/entities/drive"
import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import drivePreviewCatalog from "@agenta/i18n/catalogs/entityUi.drivePreview"
import {usePaneToast} from "@agenta/ui/pane"

const SAVE_TOAST = "drive-save"
const CONFLICT_TOAST = "drive-conflict"

/** The write on leaving a file failed, after its own toast is gone. */
export const useLeftUnsavedToast = (name: string) => {
    const t = useT(drivePreviewCatalog)
    const {show} = usePaneToast()
    const text = t("entityUi.drivePreview.couldNotSave", {name})
    return useCallback(() => void show({kind: "error", text}), [show, text])
}

/** What a draft asks the person: try a failed save again, or take the agent's text. */
export const useDriveSaveToasts = (editor: DriveFileEditor, fileKey: string, name: string) => {
    const t = useT(drivePreviewCatalog, commonCatalog)
    const {show, dismiss} = usePaneToast(fileKey)
    const latest = useRef(editor)
    latest.current = editor

    const {save, conflict} = editor
    const failedText = t("entityUi.drivePreview.couldNotSave", {name})
    const retryLabel = t("common.retry")
    const failedShown = useRef(false)
    useEffect(() => {
        if (save === "failed") failedShown.current = true
        if (!failedShown.current) return
        if (save === "idle") {
            failedShown.current = false
            dismiss(SAVE_TOAST)
            return
        }
        show({
            id: SAVE_TOAST,
            kind: "error",
            text: failedText,
            action: {label: retryLabel, onSelect: () => void latest.current.flush()},
            pinned: true,
            busy: save === "saving",
        })
    }, [save, failedText, retryLabel, show, dismiss])

    const changedText = t("entityUi.drivePreview.changedByAgent")
    const reloadLabel = t("entityUi.drivePreview.reload")
    useEffect(() => {
        if (!conflict) return
        show({
            id: CONFLICT_TOAST,
            kind: "info",
            text: changedText,
            action: {label: reloadLabel, onSelect: () => latest.current.discard()},
            pinned: true,
        })
        return () => dismiss(CONFLICT_TOAST)
    }, [conflict, changedText, reloadLabel, show, dismiss])
}
