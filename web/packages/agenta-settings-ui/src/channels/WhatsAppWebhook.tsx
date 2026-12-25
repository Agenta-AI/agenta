import {useEffect, useState} from "react"

import {richText, useT} from "@agenta/i18n"
import channelsWhatsappCatalog from "@agenta/i18n/catalogs/channels.whatsapp"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {Button, Input} from "@agenta/ui/ui"
import {Check, Copy} from "@phosphor-icons/react"

import {BLOCK_TITLE} from "./helpers"
import type {ChannelConnection} from "./types"

export const copyText = async (text: string): Promise<boolean> => {
    try {
        await navigator.clipboard.writeText(text)
        return true
    } catch {
        return false
    }
}

/** A read-only value with a copy button. */
export const CopyField = ({
    label,
    value,
    testId,
}: {
    label: string
    value: string
    testId: string
}) => {
    const t = useT(channelsWhatsappCatalog, commonCatalog)
    const [copied, setCopied] = useState(false)
    useEffect(() => {
        if (!copied) return
        const timer = setTimeout(() => setCopied(false), 1500)
        return () => clearTimeout(timer)
    }, [copied])
    return (
        <label className="flex flex-col gap-1.5">
            <span className={BLOCK_TITLE}>{label}</span>
            <span className="flex gap-2">
                <Input readOnly value={value} className="text-code" data-testid={testId} />
                <Button
                    variant="outline"
                    size="sm"
                    aria-label={t("channels.whatsapp.copyField", {
                        label: label.toLowerCase(),
                    })}
                    onClick={async () => setCopied(await copyText(value))}
                >
                    {copied ? (
                        <Check data-icon="inline-start" />
                    ) : (
                        <Copy data-icon="inline-start" />
                    )}
                    {copied ? t("common.copied") : t("common.copy")}
                </Button>
            </span>
        </label>
    )
}

/** The server returns the verify token in full only in the create response; later reads
 * mask it (`sk-****9Qa` style), and a masked value has nothing worth copying. */
export const isMaskedValue = (value: string): boolean => value.includes("****")

/**
 * The callback URL and verify token a WhatsApp connection needs in Meta's App Dashboard.
 * Meta delivers no messages until both are pasted there, so the connect flow shows them right
 * after connecting. The manage view keeps the URL findable; the token shows masked there.
 */
export const WhatsAppWebhook = ({connection}: {connection: ChannelConnection}) => {
    const t = useT(channelsWhatsappCatalog, commonCatalog)
    const verifyToken = connection.webhookVerifyToken ?? ""
    return (
        <div className="flex flex-col gap-3" data-testid="channels-whatsapp-webhook">
            <p className="m-0 text-meta leading-relaxed text-muted-foreground">
                {richText(t("channels.whatsapp.webhookHint"), {
                    code: (text) => <code>{text}</code>,
                })}
            </p>
            <CopyField
                label={t("channels.whatsapp.callbackUrl")}
                value={connection.webhookUrl ?? ""}
                testId="channels-whatsapp-webhook-url"
            />
            {isMaskedValue(verifyToken) ? (
                <label className="flex flex-col gap-1.5">
                    <span className={BLOCK_TITLE}>{t("channels.whatsapp.verifyToken")}</span>
                    <Input
                        readOnly
                        value={verifyToken}
                        className="text-code"
                        data-testid="channels-whatsapp-verify-token"
                    />
                    <span className="text-meta text-muted-foreground">
                        {t("channels.whatsapp.verifyTokenHidden")}
                    </span>
                </label>
            ) : (
                <CopyField
                    label={t("channels.whatsapp.verifyToken")}
                    value={verifyToken}
                    testId="channels-whatsapp-verify-token"
                />
            )}
        </div>
    )
}
