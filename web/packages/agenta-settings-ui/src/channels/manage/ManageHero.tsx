import {useState, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import channelsManageCatalog from "@agenta/i18n/catalogs/channels.manage"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {IconTile, ItemHero, SimpleTooltip} from "@agenta/ui/composed"
import {Badge} from "@agenta/ui/ui"

import {botHandle, connectionKindLabel, formatConnectedOn, platformLabel} from "../helpers"
import {platformLogo} from "../icons"
import type {ChannelConnection} from "../types"

import {FoldingBanner} from "./parts"

export type HeroStatus = "live" | "attention" | "off"

/** What is connected, its state in one word, and the banner that says what is wrong. */
export const ManageHero = ({
    connection,
    hostedHandle,
    status,
    banner,
}: {
    connection: ChannelConnection
    hostedHandle: string
    status: HeroStatus
    banner: ReactNode
}) => {
    const t = useT(channelsManageCatalog, commonCatalog)
    const [firstStatus] = useState(status)
    const handle = botHandle(connection, hostedHandle)
    const workspace = connection.platform === "slack" ? connection.workspaceName : null
    const connectedOn = formatConnectedOn(connection.connectedAt)
    const details = [
        connectionKindLabel(connection),
        connection.handle,
        connectedOn ? t("channels.manage.since", {date: connectedOn}) : null,
    ]
        .filter(Boolean)
        .join(" · ")
    return (
        <div className="flex min-w-0 flex-col">
            <ItemHero
                mark={<IconTile size={40}>{platformLogo(connection.platform, 20)}</IconTile>}
                title={platformLabel(connection.platform)}
                meta={
                    <SimpleTooltip title={details} side="bottom">
                        <span className="block w-fit max-w-full truncate">
                            {workspace
                                ? t("channels.manage.connectedToWorkspace", {workspace})
                                : t("channels.manage.connectedAs", {handle})}
                        </span>
                    </SimpleTooltip>
                }
                status={
                    status === "live" ? null : (
                        <Badge
                            key={status}
                            variant={status === "attention" ? "warning" : "default"}
                            className={status === firstStatus ? undefined : "ag-pane-swap"}
                        >
                            {status === "attention"
                                ? t("common.needsAttention")
                                : t("channels.manage.off")}
                        </Badge>
                    )
                }
            />
            <FoldingBanner>{banner}</FoldingBanner>
        </div>
    )
}

/** Two lines of a banner: what happened, and what to do. */
export const BannerText = ({title, children}: {title: string; children: string}) => (
    <>
        <div className="font-medium">{title}</div>
        <div>{children}</div>
    </>
)
