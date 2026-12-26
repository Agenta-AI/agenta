import {useT} from "@agenta/i18n"
import automationsPanelCatalog from "@agenta/i18n/catalogs/automations.panel"
import {
    FieldSkeleton,
    ItemHeroSkeleton,
    ListGroup,
    ListGroupSkeleton,
    ListRowSkeleton,
} from "@agenta/ui/composed"

import {AutomationSettings} from "./AutomationSettings"

/** The loading shape of an automation: its head, On, Runs, Settings. */
export const AutomationViewSkeleton = () => {
    const t = useT(automationsPanelCatalog)
    return (
        <>
            <ItemHeroSkeleton />
            <ListGroupSkeleton rows={1} />
            <ListGroup lines={2} label={{children: t("automations.panel.runs")}}>
                <ListRowSkeleton lines={2} />
                <ListRowSkeleton lines={2} index={1} />
                <ListRowSkeleton index={2} />
            </ListGroup>
            <AutomationSettings>
                <FieldSkeleton />
                <FieldSkeleton />
            </AutomationSettings>
        </>
    )
}
