import {useState, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"

import {LoadingButton} from "../../composed/controls/loading-button"
import {Button} from "../../primitives/button"

import {PaneDialog} from "./PaneDialog"

export interface PaneConfirmDialogProps {
    open: boolean
    onOpenChange: (open: boolean) => void
    title: ReactNode
    description?: ReactNode
    confirmLabel: string
    /** The action while it runs ("Deleting"). Default: a spinner over its name. */
    busyLabel?: string
    /** Default: Cancel. For a question about cancelling ("Keep it"). */
    cancelLabel?: string
    tone?: "default" | "destructive"
    /** Resolve false, or reject, to keep the dialog open with `errorText`. */
    onConfirm: () => boolean | void | Promise<boolean | void>
    errorText?: string
    /** Prevent it to place the focus yourself (the row that opened it was deleted). */
    onCloseAutoFocus?: (event: Event) => void
    /** What stays under the description and the error (a warning). */
    children?: ReactNode
}

/** One question with one action. The action is busy in place while it runs. */
export function PaneConfirmDialog({
    open,
    onOpenChange,
    title,
    description,
    confirmLabel,
    busyLabel,
    cancelLabel,
    tone = "default",
    onConfirm,
    errorText,
    onCloseAutoFocus,
    children,
}: PaneConfirmDialogProps) {
    const t = useT(commonCatalog)
    const [state, setState] = useState<"idle" | "busy" | "failed">("idle")
    const busy = state === "busy"
    const close = () => {
        if (busy) return
        setState("idle")
        onOpenChange(false)
    }
    const confirm = async () => {
        setState("busy")
        const ok = await Promise.resolve()
            .then(onConfirm)
            .catch(() => false)
        setState(ok === false ? "failed" : "idle")
        if (ok !== false) onOpenChange(false)
    }
    return (
        <PaneDialog
            open={open}
            onClose={close}
            onCloseAutoFocus={onCloseAutoFocus}
            title={title}
            description={description}
            failure={state === "failed" ? (errorText ?? t("common.thatDidNotWork")) : undefined}
            footer={
                <>
                    <Button variant="ghost" disabled={busy} onClick={close}>
                        {cancelLabel ?? t("common.cancel")}
                    </Button>
                    <LoadingButton
                        variant={tone === "destructive" ? "destructive" : "default"}
                        loading={busy}
                        loadingLabel={busyLabel}
                        onClick={() => void confirm()}
                    >
                        {confirmLabel}
                    </LoadingButton>
                </>
            }
        >
            {children}
        </PaneDialog>
    )
}
