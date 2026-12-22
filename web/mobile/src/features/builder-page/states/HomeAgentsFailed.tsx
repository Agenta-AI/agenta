import {useT} from "@agenta/i18n"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import {LoadError} from "@agenta/ui/components/presentational"

/** "Your agents" when the agent list could not load: a load error with retry. */
export const HomeAgentsFailed = ({onRetry}: {onRetry: () => void}) => {
    const t = useT(builderPageCatalog)
    return <LoadError framed title={t("builder.page.agentsFailed")} onRetry={onRetry} />
}
