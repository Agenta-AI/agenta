import type {ReactNode} from "react"

import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {LoadingButton} from "@agenta/ui/composed"
import {BottomSheet, PHONE_BUTTON_CLASS, useIsPhone} from "@agenta/ui/phone"
import {Button, Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle} from "@agenta/ui/ui"

/** A short form in a dialog, or a bottom sheet on a phone. It stays open while it saves. */
export const FormDialog = ({
    open,
    title,
    saveLabel,
    saving,
    canSave,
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
    onSave: () => void
    onClose: () => void
    /** The dialog has gone from the screen: the host drops it. */
    onClosed: () => void
    children: ReactNode
}) => {
    const t = useT(commonCatalog)
    const phone = useIsPhone()
    const onOpenChange = (next: boolean) => {
        if (!next && !saving) onClose()
    }
    const save = (
        <LoadingButton
            className={phone ? PHONE_BUTTON_CLASS : undefined}
            loading={saving}
            disabled={!canSave && !saving}
            onClick={onSave}
        >
            {saveLabel}
        </LoadingButton>
    )

    if (phone) {
        return (
            <BottomSheet
                open={open}
                onOpenChange={onOpenChange}
                title={title}
                showTitle
                actions={save}
                onCloseAutoFocus={onClosed}
            >
                <div className="px-4">{children}</div>
            </BottomSheet>
        )
    }
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent showCloseButton={false} onCloseAutoFocus={onClosed}>
                <DialogHeader>
                    <DialogTitle>{title}</DialogTitle>
                </DialogHeader>
                {children}
                <DialogFooter>
                    <Button variant="ghost" disabled={saving} onClick={onClose}>
                        {t("common.cancel")}
                    </Button>
                    {save}
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}
