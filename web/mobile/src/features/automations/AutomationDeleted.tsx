import {useT} from "@agenta/i18n"
import automationsScreensCatalog from "@agenta/i18n/catalogs/automations.screens"
import {EmptyBlock} from "@agenta/ui/composed"
import {ArrowLeft, Trash} from "@phosphor-icons/react"

import type {AutomationViewParams} from "./automationView"

/** The automation of an open view was deleted. */
export const AutomationDeleted = ({
    place,
    onBack,
}: {
    place: AutomationViewParams["place"]
    /** Absent: no list is behind the view. */
    onBack?: () => void
}) => {
    const t = useT(automationsScreensCatalog)
    return (
        <EmptyBlock
            icon={<Trash aria-hidden />}
            title={t("automations.screens.deletedTitle")}
            description={t(
                place === "tab"
                    ? "automations.screens.deletedCloseTab"
                    : "automations.screens.deletedBody",
            )}
            action={
                onBack
                    ? {
                          label: t("automations.screens.backToAutomations"),
                          icon: <ArrowLeft aria-hidden />,
                          onSelect: onBack,
                      }
                    : undefined
            }
        />
    )
}
