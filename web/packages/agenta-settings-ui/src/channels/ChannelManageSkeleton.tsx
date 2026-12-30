import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {ItemHeroSkeleton, ListGroupSkeleton} from "@agenta/ui/composed"

/** The loading shape of the manage view, while its code or its connection loads. */
export const ChannelManageSkeleton = () => {
    const t = useT(commonCatalog)
    return (
        <div
            role="status"
            aria-busy
            aria-label={t("common.loading")}
            className="flex min-w-0 flex-col gap-4"
        >
            <ItemHeroSkeleton />
            <ListGroupSkeleton label rows={2} />
            <ListGroupSkeleton label rows={2} />
        </div>
    )
}
