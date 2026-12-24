import {useRef} from "react"

import {useT} from "@agenta/i18n"
import viewStackCatalog from "@agenta/i18n/catalogs/ui.viewStack"

import {LoadingButton} from "../../composed/controls/loading-button"
import {Button} from "../../primitives/button"

import {PaneDialog} from "./PaneDialog"

export type LeaveAnswer = "keep" | "discard" | "save"

export type LeaveProblem =
    /** Save is off, and why ("Add a client ID"). */
    {kind: "invalid"; reason?: string} | {kind: "save-failed"; reason?: string}

export interface LeaveQuestion {
    title?: string
    description?: string
    /** The view's own word for Save ("Connect"). */
    saveLabel?: string
    /** "discard-only": the view cannot save from here. */
    offer: "save" | "discard-only"
    problem?: LeaveProblem
}

export interface UnsavedChangesDialogProps {
    /** Null: closed. */
    question: LeaveQuestion | null
    /** The save that the dialog started runs. It takes no other answer. */
    saving: boolean
    onAnswer: (answer: LeaveAnswer) => void
}

/** Leaving a view with edits. Escape, a click outside and a swipe down keep editing. */
export function UnsavedChangesDialog({question, saving, onAnswer}: UnsavedChangesDialogProps) {
    const t = useT(viewStackCatalog)
    // The words stay while the dialog fades out.
    const last = useRef<LeaveQuestion | null>(null)
    if (question) last.current = question
    const shown = question ?? last.current
    const answer = (next: LeaveAnswer) => {
        if (question && !saving) onAnswer(next)
    }
    const problem = shown?.problem
    return (
        <PaneDialog
            open={question !== null}
            onClose={() => answer("keep")}
            testId="unsaved-changes-dialog"
            title={shown?.title ?? t("ui.viewStack.unsavedChanges")}
            description={shown?.description}
            problem={
                problem?.kind === "save-failed"
                    ? (problem.reason ?? t("ui.viewStack.saveFailed"))
                    : problem?.reason
            }
            footer={
                <>
                    <Button variant="ghost" disabled={saving} onClick={() => answer("keep")}>
                        {t("ui.viewStack.keepEditing")}
                    </Button>
                    <Button
                        variant={shown?.offer === "discard-only" ? "destructive" : "outline"}
                        disabled={saving}
                        onClick={() => answer("discard")}
                    >
                        {t("ui.viewStack.discard")}
                    </Button>
                    {shown?.offer === "save" ? (
                        <LoadingButton
                            loading={saving}
                            disabled={problem?.kind === "invalid"}
                            onClick={() => answer("save")}
                        >
                            {shown.saveLabel ?? t("ui.viewStack.saveChanges")}
                        </LoadingButton>
                    ) : null}
                </>
            }
        />
    )
}
