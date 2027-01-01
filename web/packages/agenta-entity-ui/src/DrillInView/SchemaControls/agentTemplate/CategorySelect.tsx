/** The catalog's category filter: a select under the search field, with its own search. */
import {useState} from "react"

import {useToolCatalogCategories} from "@agenta/entities/gatewayTool"
import {useT} from "@agenta/i18n"
import integrationDrawerCatalog from "@agenta/i18n/catalogs/entityUi.integrationDrawer"
import {CaretDownIcon, FunnelIcon} from "@agenta/ui/icons"
import {PaneSearchMenu} from "@agenta/ui/pane"
import {cn, selectTriggerVariants, SkeletonBlock} from "@agenta/ui/ui"

import {categoryLabel, type CategorySelection} from "./integrationCatalogFilters"

export function CategorySelect({
    value,
    onChange,
}: {
    value: CategorySelection | null
    onChange: (next: CategorySelection | null) => void
}) {
    const t = useT(integrationDrawerCatalog)
    const {categories, isLoading, error} = useToolCatalogCategories()
    const [open, setOpen] = useState(false)
    const title = t("entityUi.integrationDrawer.category")
    const all = t("entityUi.integrationDrawer.allCategories")

    // A failed read leaves All apps and search working; the filter just has nothing to offer.
    if (error && !categories.length) return null
    if (isLoading && !categories.length)
        return <SkeletonBlock className="h-control w-full rounded-control" />
    const shown = value ? categoryLabel(value.name) : all
    return (
        <PaneSearchMenu
            open={open}
            onOpenChange={setOpen}
            title={title}
            placeholder={t("entityUi.integrationDrawer.searchCategories")}
            noMatchText={(query) => t("entityUi.integrationDrawer.noCategoriesMatch", {query})}
            noMatchHint={t("entityUi.integrationDrawer.tryAnotherName")}
            matchTrigger
            list={{
                kind: "ready",
                groups: [
                    {
                        key: "categories",
                        rows: [
                            {
                                key: "",
                                label: all,
                                checked: value === null,
                                onSelect: () => onChange(null),
                            },
                            ...categories.map(({id, name}) => ({
                                key: id,
                                label: categoryLabel(name),
                                checked: value?.id === id,
                                onSelect: () => onChange({id, name}),
                            })),
                        ],
                    },
                ],
            }}
            trigger={
                <button
                    type="button"
                    aria-haspopup="dialog"
                    aria-label={`${title}: ${shown}`}
                    className={cn(
                        selectTriggerVariants(),
                        "gap-2 in-data-[part-size=phone]:h-[var(--phone-field)]",
                    )}
                >
                    <FunnelIcon aria-hidden />
                    <span className="min-w-0 flex-1 truncate">{shown}</span>
                    <CaretDownIcon aria-hidden className="ag-caret size-3 text-muted-foreground" />
                </button>
            }
        />
    )
}
