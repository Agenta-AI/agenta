import {useT} from "@agenta/i18n"
import automationsEditorCatalog from "@agenta/i18n/catalogs/automations.editor"
import {EmptyBlock} from "@agenta/ui/composed"
import {Funnel, MagnifyingGlass} from "@phosphor-icons/react"

/** The search, or else the filters, hid every automation. */
export const AutomationNoMatch = ({
    term,
    onClearSearch,
    onResetFilters,
}: {
    term: string
    onClearSearch: () => void
    onResetFilters: () => void
}) => {
    const t = useT(automationsEditorCatalog)
    return term ? (
        <EmptyBlock
            icon={<MagnifyingGlass />}
            title={t("automations.editor.noMatchTerm", {term})}
            description={t("automations.editor.noMatchTermBody")}
            action={{label: t("automations.editor.clearSearch"), onSelect: onClearSearch}}
        />
    ) : (
        <EmptyBlock
            icon={<Funnel />}
            title={t("automations.editor.noMatchFilters")}
            description={t("automations.editor.noMatchFiltersBody")}
            action={{label: t("automations.editor.resetFilters"), onSelect: onResetFilters}}
        />
    )
}
