import {useEffect, useRef, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {LoadingButton} from "@agenta/ui/composed"
import {
    PaneBody,
    PaneDialogFrame,
    PaneFooter,
    PaneToaster,
    PaneToastProvider,
    usePaneToast,
} from "@agenta/ui/pane"
import {Button} from "@agenta/ui/ui"

const FAILED = "form-dialog-failed"

/** The save toast with Retry. */
const FailureToast = ({text, onRetry}: {text: string; onRetry: () => void}) => {
    const t = useT(commonCatalog)
    const toast = usePaneToast()
    const retry = useRef(onRetry)
    retry.current = onRetry
    useEffect(() => {
        toast.show({
            id: FAILED,
            kind: "error",
            text,
            action: {label: t("common.retry"), onSelect: () => retry.current()},
        })
        return () => toast.dismiss(FAILED)
    }, [toast, text, t])
    return null
}

/** A short form in a dialog, or a bottom sheet on a phone. */
export const FormDialog = ({
    open,
    title,
    saveLabel,
    saving,
    canSave,
    failure,
    onSave,
    onClose,
    onClosed,
    children,
}: {
    open: boolean
    title: string
    saveLabel: string
    saving: boolean
    canSave: boolean
    /** Why the save failed; null while a save runs. */
    failure?: string | null
    onSave: () => void
    onClose: () => void
    /** The dialog has gone from the screen: the host drops it. */
    onClosed: () => void
    children: ReactNode
}) => {
    const t = useT(commonCatalog)
    // It stays while it saves.
    const close = () => {
        if (!saving) onClose()
    }
    return (
        <PaneDialogFrame open={open} title={title} onClose={close} onClosed={onClosed}>
            {/* Its own toasts: the page's are behind the dialog, where a press closes it. */}
            <PaneToastProvider>
                <h2 aria-hidden className="m-0 px-4 pt-4 text-title text-foreground">
                    {title}
                </h2>
                <PaneBody>{children}</PaneBody>
                <PaneFooter>
                    <Button variant="ghost" disabled={saving} onClick={close}>
                        {t("common.cancel")}
                    </Button>
                    <LoadingButton loading={saving} disabled={!canSave && !saving} onClick={onSave}>
                        {saveLabel}
                    </LoadingButton>
                </PaneFooter>
                {failure ? <FailureToast text={failure} onRetry={onSave} /> : null}
                <PaneToaster />
            </PaneToastProvider>
        </PaneDialogFrame>
    )
}
