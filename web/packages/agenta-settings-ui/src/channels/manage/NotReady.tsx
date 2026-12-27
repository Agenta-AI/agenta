import {useT} from "@agenta/i18n"
import channelsManageCatalog from "@agenta/i18n/catalogs/channels.manage"
import {Banner, ListGroupSkeleton} from "@agenta/ui/composed"

/** The connection has no id yet, so nothing about it can be read or changed. */
export const NotReady = () => {
    const t = useT(channelsManageCatalog)
    return (
        <div className="flex min-w-0 flex-col gap-4" data-testid="channels-not-ready">
            <Banner tone="warning">{t("channels.manage.notReady")}</Banner>
            <ListGroupSkeleton label rows={2} />
        </div>
    )
}
