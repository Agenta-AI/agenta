import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {SkeletonBlock} from "@agenta/ui/ui"

/**
 * The Configuration tab while its code loads: the summary card and two sections. It sits in the
 * run page's first load, so it reads the common catalog the page already has.
 */
export const ConfigurationSkeleton = () => {
    const t = useT(commonCatalog)
    return (
        <div
            role="status"
            aria-label={t("common.loading")}
            className="grid grid-cols-1 gap-4 lg:grid-cols-[264px_minmax(0,1fr)]"
        >
            <SkeletonBlock className="h-40 w-full rounded-lg" />
            <div className="flex flex-col gap-4">
                <SkeletonBlock className="h-32 w-full rounded-lg" />
                <SkeletonBlock className="h-48 w-full rounded-lg" />
            </div>
        </div>
    )
}
