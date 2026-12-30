import {useT} from "@agenta/i18n"
import channelsConnectCatalog from "@agenta/i18n/catalogs/channels.connect"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {ListGroupSkeleton} from "@agenta/ui/composed"
import {Button, SkeletonBlock} from "@agenta/ui/ui"

import {CONNECT_BODY, ConnectFooter} from "./connect/ConnectParts"
import {SetupFieldsSkeleton} from "./connect/SetupFields"
import type {ChannelInstallMode, ChannelPlatform} from "./types"

/** The numbered steps of the platforms with one method. */
const STEP_COUNT = {whatsapp: 3, discord: 3, teams: 4} as const

/** The connect flow while its code loads: the parts of the platform, and the footer it will have. */
export const ChannelConnectSkeleton = ({
    platform,
    mode = "hosted",
    onCancel,
}: {
    platform: ChannelPlatform
    mode?: ChannelInstallMode
    onCancel?: () => void
}) => {
    const t = useT(channelsConnectCatalog, commonCatalog)
    const primary: Record<ChannelPlatform, string> = {
        slack: mode === "hosted" ? t("channels.connect.addToSlack") : t("common.continue"),
        telegram:
            mode === "hosted" ? t("channels.connect.getLink") : t("channels.connect.connectBot"),
        whatsapp: t("channels.connect.connectWhatsApp"),
        discord: t("channels.connect.connectBot"),
        teams: t("channels.connect.connectBot"),
    }
    return (
        <div aria-busy className={CONNECT_BODY}>
            {platform === "slack" || platform === "telegram" ? (
                <>
                    <div className="flex flex-col gap-1.5">
                        <span className="flex h-5 items-center">
                            <SkeletonBlock className="h-3 w-20" />
                        </span>
                        <SkeletonBlock shape="soft" className="h-18.5" />
                    </div>
                    <span className="flex h-4 items-center">
                        <SkeletonBlock className="h-2.5 w-11/12" />
                    </span>
                </>
            ) : (
                <>
                    <ListGroupSkeleton rows={STEP_COUNT[platform]} lines={2} />
                    <SetupFieldsSkeleton platform={platform} />
                </>
            )}
            <ConnectFooter onCancel={onCancel}>
                <Button disabled>{primary[platform]}</Button>
            </ConnectFooter>
        </div>
    )
}
