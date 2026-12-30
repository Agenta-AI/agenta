import {richText, useT} from "@agenta/i18n"
import channelsWhatsappCatalog from "@agenta/i18n/catalogs/channels.whatsapp"
import {GroupLabel} from "@agenta/ui/composed"
import {Field, Input} from "@agenta/ui/ui"

import {CopyField} from "./CopyField"
import type {ChannelConnection} from "./types"

/** The server returns the verify token in full only in the create response; later reads
 * mask it (`sk-****9Qa` style), and a masked value has nothing worth copying. */
const isMaskedValue = (value: string): boolean => value.includes("****")

/** Where the two values go in Meta's App Dashboard. */
export const WebhookHint = () => {
    const t = useT(channelsWhatsappCatalog)
    return richText(t("channels.whatsapp.webhookHint"), {
        code: (text) => <code className="font-mono text-code">{text}</code>,
    })
}

/** The callback URL and the verify token of a WhatsApp connection. */
export const WhatsAppWebhookFields = ({connection}: {connection: ChannelConnection}) => {
    const t = useT(channelsWhatsappCatalog)
    const verifyToken = connection.webhookVerifyToken ?? ""
    return (
        <div className="flex flex-col gap-3" data-testid="channels-whatsapp-webhook">
            <CopyField
                mono
                label={t("channels.whatsapp.callbackUrl")}
                value={connection.webhookUrl ?? ""}
                data-testid="channels-whatsapp-webhook-url"
            />
            {isMaskedValue(verifyToken) ? (
                <Field
                    label={t("channels.whatsapp.verifyToken")}
                    tooltip={t("channels.whatsapp.verifyTokenHidden")}
                >
                    <Input
                        readOnly
                        value={verifyToken}
                        className="font-mono"
                        data-testid="channels-whatsapp-verify-token"
                    />
                </Field>
            ) : (
                <CopyField
                    mono
                    label={t("channels.whatsapp.verifyToken")}
                    value={verifyToken}
                    data-testid="channels-whatsapp-verify-token"
                />
            )}
        </div>
    )
}

/** The webhook section of the manage view. */
export const WhatsAppWebhook = ({connection}: {connection: ChannelConnection}) => {
    const t = useT(channelsWhatsappCatalog)
    return (
        <div className="flex flex-col gap-1.5">
            <GroupLabel help={<WebhookHint />}>{t("channels.whatsapp.section")}</GroupLabel>
            <WhatsAppWebhookFields connection={connection} />
        </div>
    )
}
