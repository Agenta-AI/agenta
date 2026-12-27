import {useState} from "react"

import {useT} from "@agenta/i18n"
import channelsConnectCatalog from "@agenta/i18n/catalogs/channels.connect"
import channelsWhatsappCatalog from "@agenta/i18n/catalogs/channels.whatsapp"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {Banner} from "@agenta/ui/composed"
import {Button} from "@agenta/ui/ui"
import {CheckCircle} from "@phosphor-icons/react"

import type {ChannelConnection} from "../types"
import {WebhookHint, WhatsAppWebhookFields} from "../WhatsAppWebhook"

import {CONNECT_BODY, ConnectFooter, ConnectNote, ConnectSteps} from "./ConnectParts"
import {ConnectButton, RejectionBanner, SetupFields} from "./SetupFields"
import type {PlatformConnectProps} from "./types"
import {useConnectToast} from "./useConnectToast"
import {useCustomSetup} from "./useCustomSetup"

const META_APPS_URL = "https://developers.facebook.com/apps"
const PRICING_URL =
    "https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing"

/** WhatsApp: the customer's own number, then the webhook values that Meta needs. */
export const WhatsAppConnect = ({actions, onConnected, onCancel}: PlatformConnectProps) => {
    const t = useT(channelsConnectCatalog, channelsWhatsappCatalog, commonCatalog)
    const toast = useConnectToast()
    // Kept on screen after the connect: Meta sends no message until both values are pasted there.
    const [created, setCreated] = useState<ChannelConnection | null>(null)
    const setup = useCustomSetup({
        platform: "whatsapp",
        actions,
        onCreated: async (connection) => {
            if (connection?.webhookUrl && connection.webhookVerifyToken) {
                setCreated(connection)
                return
            }
            await onConnected()
            toast.connected("whatsapp")
        },
    })

    if (created)
        return (
            <div
                key="webhook"
                className={`${CONNECT_BODY} ag-pane-swap`}
                data-testid="channels-whatsapp-connected"
            >
                <Banner tone="info" icon={<CheckCircle />}>
                    {t("channels.connect.whatsappConnected")}
                </Banner>
                <ConnectNote>
                    <WebhookHint />
                </ConnectNote>
                <WhatsAppWebhookFields connection={created} />
                <ConnectFooter>
                    <Button onClick={() => void onConnected()}>{t("common.done")}</Button>
                </ConnectFooter>
            </div>
        )
    return (
        <div key="setup" className={CONNECT_BODY}>
            <RejectionBanner platform="whatsapp" rejection={setup.rejection} />
            <Banner
                tone="info"
                actions={[
                    {
                        label: t("channels.connect.whatsappPricing"),
                        onSelect: () => window.open(PRICING_URL, "_blank", "noopener"),
                    },
                ]}
            >
                {t("channels.connect.whatsappNote")}
            </Banner>
            <ConnectSteps
                steps={[
                    {
                        title: t("channels.connect.metaAppTitle"),
                        meta: t("channels.connect.metaAppBody"),
                        href: META_APPS_URL,
                    },
                    {
                        title: t("channels.connect.copyValuesTitle"),
                        meta: t("channels.connect.copyValuesBody"),
                        tooltip: t("channels.connect.copyValuesHelp"),
                    },
                    {
                        title: t("channels.connect.pasteHereTitle"),
                        meta: t("channels.connect.pasteHereBody"),
                    },
                ]}
            />
            <SetupFields platform="whatsapp" setup={setup} />
            <ConnectFooter onCancel={onCancel} busy={setup.connecting}>
                <ConnectButton setup={setup} label={t("channels.connect.connectWhatsApp")} />
            </ConnectFooter>
        </div>
    )
}
