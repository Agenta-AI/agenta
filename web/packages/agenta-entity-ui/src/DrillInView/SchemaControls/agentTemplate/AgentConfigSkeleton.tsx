import {useT} from "@agenta/i18n"
import configItemsCatalog from "@agenta/i18n/catalogs/entityUi.configItems"
import {AgentSectionsSkeleton} from "@agenta/ui/composed"

import {usePhoneSections} from "./phoneSections"

/** The agent's sections while they load: a pane's groups, or a phone's rows. */
const AgentConfigSkeleton = () => {
    const t = useT(configItemsCatalog)
    const phone = usePhoneSections() !== null
    return (
        <div role="status" aria-busy aria-label={t("entityUi.configItems.loadingAgentConfig")}>
            <AgentSectionsSkeleton layout={phone ? "rows" : "groups"} />
        </div>
    )
}

export default AgentConfigSkeleton
