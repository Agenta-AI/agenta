import {useT, type CatalogKey} from "@agenta/i18n"
import channelsManageCatalog from "@agenta/i18n/catalogs/channels.manage"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {Banner} from "@agenta/ui/composed"

import {platformLabel} from "../helpers"
import type {ChannelPlatform} from "../types"

import {BannerText} from "./ManageHero"

type ManageKey = CatalogKey<typeof channelsManageCatalog>

/** What the platform did to a custom install, and what to do. A Slack app is installed again. */
const REJECTED: Record<Exclude<ChannelPlatform, "slack">, {title: ManageKey; help: ManageKey}> = {
    telegram: {
        title: "channels.manage.telegramRevokedToken",
        help: "channels.manage.revokedHelpTelegram",
    },
    discord: {
        title: "channels.manage.discordRevokedToken",
        help: "channels.manage.revokedHelpDiscord",
    },
    whatsapp: {
        title: "channels.manage.metaRejectedToken",
        help: "channels.manage.revokedHelpWhatsApp",
    },
    teams: {
        title: "channels.manage.microsoftRejectedSecret",
        help: "channels.manage.revokedHelpTeams",
    },
}

/** The connection stopped answering. `onUpdateToken` is absent while the token form is open. */
export const RevokedBanner = ({
    platform,
    agentName,
    fix,
    onUpdateToken,
    onReconnect,
}: {
    platform: ChannelPlatform
    agentName: string
    fix: "token" | "reconnect"
    onUpdateToken?: () => void
    onReconnect?: () => void
}) => {
    const t = useT(channelsManageCatalog, commonCatalog)
    const rejected = fix === "token" && platform !== "slack" ? REJECTED[platform] : null
    const label = rejected ? t("channels.manage.updateToken") : t("common.reconnect")
    const onSelect = rejected ? onUpdateToken : onReconnect
    return (
        <Banner tone="destructive" actions={onSelect ? [{label, onSelect}] : undefined}>
            <BannerText
                title={
                    rejected
                        ? t(rejected.title)
                        : t("channels.manage.appUninstalled", {platform: platformLabel(platform)})
                }
            >
                {t(rejected ? rejected.help : "channels.manage.revokedHelpApp", {agent: agentName})}
            </BannerText>
        </Banner>
    )
}
