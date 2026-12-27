import {useT} from "@agenta/i18n"
import channelsManageCatalog from "@agenta/i18n/catalogs/channels.manage"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {PaneConfirmDialog} from "@agenta/ui/pane"

import {disconnectSubject, platformLabel} from "../helpers"
import type {ChannelConnection} from "../types"

export const DisconnectDialog = ({
    connection,
    agentName,
    open,
    onOpenChange,
    onDisconnect,
}: {
    connection: ChannelConnection
    agentName: string
    open: boolean
    onOpenChange: (open: boolean) => void
    /** Rejects when the connection is still there. */
    onDisconnect: () => Promise<void>
}) => {
    const t = useT(channelsManageCatalog, commonCatalog)
    const subject = disconnectSubject(connection)
    // Nobody finished the link, so there is a link to cancel and no answers to stop.
    const pending = connection.status === "pending"
    return (
        <PaneConfirmDialog
            open={open}
            onOpenChange={onOpenChange}
            tone="destructive"
            title={t(
                pending ? "channels.manage.cancelLinkTitle" : "channels.manage.disconnectTitle",
                {subject},
            )}
            description={t(
                pending ? "channels.manage.cancelLinkBody" : "channels.manage.disconnectBody",
                {agent: agentName},
            )}
            confirmLabel={pending ? t("channels.manage.cancelLink") : t("common.disconnect")}
            cancelLabel={pending ? t("channels.manage.keepIt") : undefined}
            onConfirm={onDisconnect}
            errorText={t("channels.manage.disconnectFailed", {
                platform: platformLabel(connection.platform),
            })}
        />
    )
}
