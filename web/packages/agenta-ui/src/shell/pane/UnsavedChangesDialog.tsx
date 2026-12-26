import {useRef} from "react"

import {useT} from "@agenta/i18n"
import viewStackCatalog from "@agenta/i18n/catalogs/ui.viewStack"

import {LoadingButton} from "../../composed/controls/loading-button"
import {Banner} from "../../composed/feedback/banner"
import {Button} from "../../primitives/button"

import {usePaneLayout} from "./layoutContext"
import {PaneDialog} from "./PaneDialog"

export type LeaveAnswer = "keep" | "discard" | "save"

export type LeaveProblem =
    /** Save is off, and why ("Add a client ID"). */
    | {kind: "invalid"; reason: string}
    /** `text` is in the toast that shows with the question. */
    | {kind: "save-failed"; text: string}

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

/** Leaving a view with edits. The ×, Escape, a click outside and a swipe down keep editing. */
export function UnsavedChangesDialog({question, saving, onAnswer}: UnsavedChangesDialogProps) {
    const t = useT(viewStackCatalog)
    const phone = usePaneLayout().kind === "phone"
    // The words stay while the dialog fades out.
    const last = useRef<LeaveQuestion | null>(null)
    if (question) last.current = question
    const shown = question ?? last.current
    const answer = (next: LeaveAnswer) => {
        if (question && !saving) onAnswer(next)
    }
    const problem = shown?.problem
    const failed = problem?.kind === "save-failed" ? problem.text : undefined
    return (
        <PaneDialog
            open={question !== null}
            onClose={() => answer("keep")}
            testId="unsaved-changes-dialog"
            title={shown?.title ?? t("ui.viewStack.unsavedChanges")}
            description={shown?.description}
            // A sheet covers the place of the toast.
            failure={phone ? failed : undefined}
            toastOnTop={!phone && failed !== undefined}
            dismiss={{label: t("ui.viewStack.keepEditing"), disabled: saving}}
            footer={
                <>
                    <Button
                        variant={shown?.offer === "discard-only" ? "destructive" : "ghost"}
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
        >
            {problem?.kind === "invalid" ? <Banner tone="warning">{problem.reason}</Banner> : null}
        </PaneDialog>
    )
}
