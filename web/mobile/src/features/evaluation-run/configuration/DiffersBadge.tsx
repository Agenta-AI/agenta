import {useT} from "@agenta/i18n"
import runConfigurationCatalog from "@agenta/i18n/catalogs/evaluations.runConfiguration"

/** The compare mark of a field whose value differs from the base run's, in words, not color alone. */
export const DiffersBadge = () => {
    const t = useT(runConfigurationCatalog)
    return (
        <span className="inline-flex shrink-0 items-center rounded-md bg-warning/10 px-2 text-meta text-warning">
            {t("evaluations.runConfiguration.differs")}
        </span>
    )
}
