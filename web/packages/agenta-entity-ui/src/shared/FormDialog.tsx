import type {ReactNode} from "react"

import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {Banner, LoadingButton} from "@agenta/ui/composed"
import {PaneBody, PaneDialogFrame, PaneFooter, PaneViewHeader} from "@agenta/ui/pane"
import {Button} from "@agenta/ui/ui"
import {XIcon} from "@phosphor-icons/react"

/** A short form in a dialog, as the view dialogs look, or a bottom sheet on a phone. */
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
    /** Why the save failed. A toast would be behind the dialog. It stays until the next answer. */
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
            <PaneViewHeader
                crumbs={[{key: "form", title: {kind: "text", text: title}}]}
                actions={[
                    {
                        key: "close",
                        label: t("common.close"),
                        icon: <XIcon aria-hidden />,
                        display: "icon",
                        onSelect: close,
                    },
                ]}
            />
            <PaneBody>
                {failure ? (
                    <div data-dialog-failure>
                        <Banner
                            tone="destructive"
                            actions={[{label: t("common.retry"), busy: saving, onSelect: onSave}]}
                        >
                            {failure}
                        </Banner>
                    </div>
                ) : null}
                {children}
            </PaneBody>
            <PaneFooter>
                <Button variant="ghost" disabled={saving} onClick={close}>
                    {t("common.cancel")}
                </Button>
                <LoadingButton loading={saving} disabled={!canSave && !saving} onClick={onSave}>
                    {saveLabel}
                </LoadingButton>
            </PaneFooter>
        </PaneDialogFrame>
    )
}
