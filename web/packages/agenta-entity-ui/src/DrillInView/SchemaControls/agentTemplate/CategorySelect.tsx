/** The catalog's category filter: a searchable select under the search field. */
import {useToolCatalogCategories} from "@agenta/entities/gatewayTool"
import {useT} from "@agenta/i18n"
import integrationDrawerCatalog from "@agenta/i18n/catalogs/entityUi.integrationDrawer"
import {Combobox, SkeletonBlock} from "@agenta/ui/ui"
import {FunnelSimpleIcon} from "@phosphor-icons/react"

import {categoryLabel, type CategorySelection} from "./integrationCatalogFilters"

const ALL = "__all__"

export function CategorySelect({
    value,
    onChange,
}: {
    value: CategorySelection | null
    onChange: (next: CategorySelection | null) => void
}) {
    const t = useT(integrationDrawerCatalog)
    const {categories, isLoading, error} = useToolCatalogCategories()
    const all = t("entityUi.integrationDrawer.allCategories")

    // A failed read leaves All apps and search working; the filter just has nothing to offer.
    if (error && !categories.length) return null
    if (isLoading && !categories.length)
        return <SkeletonBlock className="h-control w-full rounded-control" />
    return (
        <Combobox
            aria-label={t("entityUi.integrationDrawer.category")}
            className="w-full"
            prefix={<FunnelSimpleIcon aria-hidden className="shrink-0" />}
            options={[
                {value: ALL, label: all, searchValue: all},
                ...categories.map((category) => {
                    const label = categoryLabel(category.name)
                    return {value: category.id, label, searchValue: label}
                }),
            ]}
            value={value?.id ?? ALL}
            emptyText={t("entityUi.integrationDrawer.noCategoriesMatch")}
            onChange={(id) => {
                const match = categories.find((category) => category.id === id)
                onChange(match ? {id: match.id, name: match.name} : null)
            }}
        />
    )
}
