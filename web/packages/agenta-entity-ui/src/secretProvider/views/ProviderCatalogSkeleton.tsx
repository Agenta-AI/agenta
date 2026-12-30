import {useT} from "@agenta/i18n"
import providerDrawerCatalog from "@agenta/i18n/catalogs/entityUi.providerDrawer"
import {GroupLabel, ListGroupSkeleton} from "@agenta/ui/composed"
import {PaneBody} from "@agenta/ui/pane"
import {useViewTitle} from "@agenta/ui/view-stack"

/** The catalog while its code or the connections load: the real search field, off, and the rows. */
export const ProviderCatalogSkeleton = () => {
    const t = useT(providerDrawerCatalog)
    return (
        <PaneBody>
            <div className="flex min-w-0 flex-col gap-1.5">
                <GroupLabel
                    text="loading"
                    search={{
                        value: "",
                        onChange: () => undefined,
                        placeholder: t("entityUi.providerDrawer.searchProviders"),
                        disabled: true,
                    }}
                >
                    {t("entityUi.providerDrawer.modelProviders")}
                </GroupLabel>
                <ListGroupSkeleton rows={2} />
            </div>
            <ListGroupSkeleton label rows={6} />
        </PaneBody>
    )
}

/** "Add a provider" while its code loads. */
export const ProviderAddLoading = () => {
    const t = useT(providerDrawerCatalog)
    useViewTitle(t("entityUi.providerDrawer.addProvider"))
    return <ProviderCatalogSkeleton />
}
