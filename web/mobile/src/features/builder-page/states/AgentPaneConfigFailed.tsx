import {useT} from "@agenta/i18n"
import schemaControlsCatalog from "@agenta/i18n/catalogs/entityUi.schemaControls"
import {LoadError} from "@agenta/ui/components/presentational"

/** An agent tab's Agent or Automations pane tab when the agent's configuration could not load. */
export const AgentPaneConfigFailed = ({onRetry}: {onRetry: () => void}) => {
    const t = useT(schemaControlsCatalog)
    return (
        <div className="p-4">
            <LoadError
                framed
                title={t("entityUi.schemaControls.configCouldNotLoad")}
                onRetry={onRetry}
            />
        </div>
    )
}
