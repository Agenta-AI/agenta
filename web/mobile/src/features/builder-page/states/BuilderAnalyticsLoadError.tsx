import {useT} from "@agenta/i18n"
import agentPagesPageCatalog from "@agenta/i18n/catalogs/agentPages.page"
import {LoadError} from "@agenta/ui/components/presentational"

/** The Builder's Analytics page when the Builder could not be read: a load error with retry. */
export const BuilderAnalyticsLoadError = ({onRetry}: {onRetry: () => void}) => {
    const t = useT(agentPagesPageCatalog)
    return (
        <LoadError framed title={t("agentPages.page.builderAnalyticsFailed")} onRetry={onRetry} />
    )
}
