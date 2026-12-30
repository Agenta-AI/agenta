import {useT} from "@agenta/i18n"
import integrationViewsCatalog from "@agenta/i18n/catalogs/entityUi.integrationViews"
import {Banner} from "@agenta/ui/composed"
import {useIsPanePhone} from "@agenta/ui/pane"
import {LockSimpleIcon} from "@phosphor-icons/react"

/** Why every control of an item view is off. A phone draws none. */
export function ReadOnlyAgentBanner() {
    const t = useT(integrationViewsCatalog)
    if (useIsPanePhone()) return null
    return (
        <Banner tone="neutral" icon={<LockSimpleIcon />}>
            {t("entityUi.integrationViews.readOnlyAgent")}
        </Banner>
    )
}
