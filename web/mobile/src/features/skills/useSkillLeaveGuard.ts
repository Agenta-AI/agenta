import {useCallback, useEffect, useRef, useState} from "react"

import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {usePaneToast, type UnsavedChangesDialogProps} from "@agenta/ui/pane"

import {useUnsavedGuard} from "../automations/useUnsavedGuard"

/** "failed": the dialog stays and says so. "invalid": it closes, and the form says what is wrong. */
type LeaveSaveResult = "done" | "invalid" | "failed"

/**
 * Asks before leaving a skill with unsaved changes; `leave(url)` goes without asking. The screen
 * draws the `UnsavedChangesDialog` from `dialog`.
 */
export const useSkillLeaveGuard = ({
    dirty,
    description,
    save,
}: {
    dirty: boolean
    description: string
    /** Offers the write in the dialog; a write that is done leaves by itself. */
    save?: {label: string; failedText: string; run: () => Promise<LeaveSaveResult>}
}) => {
    const t = useT(commonCatalog)
    const toast = usePaneToast()
    const [pending, setPending] = useState<{go: () => void; failed: boolean} | null>(null)
    const [saving, setSaving] = useState(false)
    const ask = useCallback((go: () => void) => setPending({go, failed: false}), [])
    const confirm = useCallback(({onOk}: {onOk: () => void}) => ask(onOk), [ask])
    const leave = useUnsavedGuard({dirty, confirm, title: "", message: description})
    /** For a step inside the page, which no route change guards. */
    const discardThen = useCallback((go: () => void) => (dirty ? ask(go) : go()), [ask, dirty])

    const runSave = async () => {
        if (!save) return
        setSaving(true)
        const result = await save.run()
        setSaving(false)
        setPending((current) =>
            current && result === "failed" ? {...current, failed: true} : null,
        )
        if (result !== "failed") return
        toast.show({
            id: "skill-create-failed",
            kind: "error",
            text: save.failedText,
            action: {label: t("common.retry"), onSelect: () => void latestSave.current()},
        })
    }
    const latestSave = useRef(runSave)
    latestSave.current = runSave

    const dialog: UnsavedChangesDialogProps = {
        question: pending
            ? {
                  description,
                  saveLabel: save?.label,
                  offer: save ? "save" : "discard-only",
                  problem:
                      pending.failed && save
                          ? {kind: "save-failed", text: save.failedText}
                          : undefined,
              }
            : null,
        saving,
        onAnswer: (answer) => {
            if (answer === "save") {
                void runSave()
                return
            }
            setPending(null)
            if (answer === "discard") pending?.go()
        },
    }

    useEffect(() => {
        if (!dirty) return
        const onBeforeUnload = (event: BeforeUnloadEvent) => {
            event.preventDefault()
            event.returnValue = ""
        }
        window.addEventListener("beforeunload", onBeforeUnload)
        return () => window.removeEventListener("beforeunload", onBeforeUnload)
    }, [dirty])

    return {leave, dialog, discardThen}
}
