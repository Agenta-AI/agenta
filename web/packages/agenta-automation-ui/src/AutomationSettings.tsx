import type {ReactNode} from "react"

import {useT} from "@agenta/i18n"
import automationsPanelCatalog from "@agenta/i18n/catalogs/automations.panel"
import {GroupLabel, PART} from "@agenta/ui/composed"
import {cn} from "@agenta/ui/ui"

/** "Settings" over the fields of an automation. */
export const AutomationSettings = ({children}: {children: ReactNode}) => {
    const t = useT(automationsPanelCatalog)
    return (
        <section className={cn("flex min-w-0 flex-col", PART.labelGap)}>
            <GroupLabel>{t("automations.panel.settings")}</GroupLabel>
            <div className="flex min-w-0 flex-col gap-3">{children}</div>
        </section>
    )
}
