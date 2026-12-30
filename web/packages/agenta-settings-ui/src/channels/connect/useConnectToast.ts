import {useMemo} from "react"

import {useT} from "@agenta/i18n"
import channelsConnectCatalog from "@agenta/i18n/catalogs/channels.connect"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {usePaneToast} from "@agenta/ui/pane"

import {platformLabel} from "../helpers"
import type {ChannelPlatform} from "../types"

const ERROR_ID = "channel-connect-error"

/** The toasts of a connect flow. One error at a time; it leaves with the flow. */
export const useConnectToast = () => {
    const t = useT(channelsConnectCatalog, commonCatalog)
    const toast = usePaneToast("channel-connect")
    return useMemo(
        () => ({
            connected: (platform: ChannelPlatform) =>
                toast.show({
                    kind: "success",
                    text: t("channels.connect.connectedToast", {
                        platform: platformLabel(platform),
                    }),
                }),
            success: (text: string) => toast.show({kind: "success", text}),
            fail: (text: string, onRetry: () => void) =>
                toast.show({
                    id: ERROR_ID,
                    kind: "error",
                    text,
                    pinned: true,
                    action: {label: t("common.retry"), onSelect: onRetry},
                }),
            clear: () => toast.dismiss(ERROR_ID),
        }),
        [t, toast],
    )
}
