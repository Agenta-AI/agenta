import {useT} from "@agenta/i18n"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import {LoadError} from "@agenta/ui/components/presentational"

/** The Sessions pane tab's list when the sessions could not load: a load error with retry. */
export const PaneSessionListFailed = ({onRetry}: {onRetry: () => void}) => {
    const t = useT(builderPageCatalog)
    return <LoadError framed title={t("builder.page.sessionsFailed")} onRetry={onRetry} />
}
