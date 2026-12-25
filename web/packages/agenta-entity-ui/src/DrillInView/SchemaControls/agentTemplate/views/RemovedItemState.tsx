/** An item view whose item left the agent while open: one line and Back. */
import type {ReactNode} from "react"

import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {EmptyBlock} from "@agenta/ui/composed"
import {PaneBody} from "@agenta/ui/pane"
import {ArrowLeft} from "@phosphor-icons/react"

export function RemovedItemState({
    icon,
    message,
    onBack,
}: {
    /** The section's icon. */
    icon: ReactNode
    message: string
    onBack: () => void
}) {
    const t = useT(commonCatalog)
    return (
        <PaneBody>
            <EmptyBlock
                icon={icon}
                title={message}
                action={{label: t("common.back"), icon: <ArrowLeft />, onSelect: onBack}}
            />
        </PaneBody>
    )
}
