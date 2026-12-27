import {useT, type CatalogKey} from "@agenta/i18n"
import channelsActionsCatalog from "@agenta/i18n/catalogs/channels.actions"
import channelsLabelsCatalog from "@agenta/i18n/catalogs/channels.labels"
import channelsManageCatalog from "@agenta/i18n/catalogs/channels.manage"
import {ListGroup, ListRowSkeleton, LoadErrorBanner} from "@agenta/ui/composed"
import {ChatCircleIcon, HashIcon, UsersThreeIcon} from "@phosphor-icons/react"

import {hasChannels} from "../helpers"
import type {ChannelPlatform} from "../types"

import {LabelledBlock, SwitchRow} from "./parts"
import type {ChannelBehaviorControl} from "./useChannelBehavior"

type ManageKey = CatalogKey<typeof channelsManageCatalog>

/** The shared places of a platform, and when it answers there. WhatsApp is one-to-one only. */
const PLACES: Record<ChannelPlatform, {title: ManageKey; help: ManageKey} | null> = {
    slack: {title: "channels.manage.channels", help: "channels.manage.groupHelpSlack"},
    discord: {title: "channels.manage.channels", help: "channels.manage.groupHelpSlack"},
    telegram: {title: "channels.manage.groupChats", help: "channels.manage.groupHelp"},
    teams: {title: "channels.manage.channelsAndGroupChats", help: "channels.manage.groupHelpTeams"},
    whatsapp: null,
}

/** The switches for direct messages and for shared places. */
export const AnswersInSection = ({
    platform,
    handle,
    control,
    disabledReason,
}: {
    platform: ChannelPlatform
    handle: string
    control: ChannelBehaviorControl
    /** The connection answers nowhere now, and why. */
    disabledReason?: string
}) => {
    const t = useT(channelsActionsCatalog, channelsLabelsCatalog, channelsManageCatalog)
    const {behavior, failed, retrying, saving, reload, toggle} = control
    const places = PLACES[platform]
    const label = {children: t("channels.manage.answersIn")}
    if (failed)
        return (
            <LabelledBlock label={label}>
                <LoadErrorBanner
                    tone="warning"
                    text={t("channels.actions.readBehaviorFailed")}
                    onRetry={() => void reload()}
                    retrying={retrying}
                />
            </LabelledBlock>
        )
    return (
        <ListGroup label={label} foldKey={behavior ? "rows" : "loading"}>
            {behavior ? (
                <SwitchRow
                    key="dm"
                    icon={<ChatCircleIcon />}
                    title={t("channels.labels.directMessages")}
                    help={
                        platform === "slack"
                            ? t("channels.manage.dmHelpSlack", {handle})
                            : t("channels.manage.dmHelp")
                    }
                    checked={behavior.dm}
                    saving={saving === "dm"}
                    disabled={saving !== null}
                    disabledReason={disabledReason}
                    onChange={(next) => void toggle("dm", next)}
                    testId="channels-behavior-dm"
                />
            ) : (
                <ListRowSkeleton key="dm-loading" index={1} />
            )}
            {!places ? null : behavior ? (
                <SwitchRow
                    key="group"
                    icon={hasChannels(platform) ? <HashIcon /> : <UsersThreeIcon />}
                    title={t(places.title)}
                    help={t(places.help, {handle})}
                    checked={behavior.group}
                    saving={saving === "group"}
                    disabled={saving !== null}
                    disabledReason={disabledReason}
                    onChange={(next) => void toggle("group", next)}
                    testId="channels-behavior-group"
                />
            ) : (
                <ListRowSkeleton key="group-loading" index={2} />
            )}
        </ListGroup>
    )
}
