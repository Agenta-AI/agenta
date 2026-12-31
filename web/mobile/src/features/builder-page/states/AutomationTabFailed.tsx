import {useT} from "@agenta/i18n"
import automationsScreensCatalog from "@agenta/i18n/catalogs/automations.screens"
import {LoadError} from "@agenta/ui/components/presentational"

/** An automation tab when the automation could not load: a load error with retry, not "no access". */
export const AutomationTabFailed = ({onRetry}: {onRetry: () => void}) => {
    const t = useT(automationsScreensCatalog)
    return (
        <div className="p-4">
            <LoadError framed title={t("automations.screens.loadFailed")} onRetry={onRetry} />
        </div>
    )
}
