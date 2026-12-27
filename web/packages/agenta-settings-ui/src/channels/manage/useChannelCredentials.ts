import {useState} from "react"

import {createT, useT} from "@agenta/i18n"
import channelsManageCatalog from "@agenta/i18n/catalogs/channels.manage"
import {usePaneToast} from "@agenta/ui/pane"

import type {ChannelPlatform, ChannelSetupField, ChannelsActions} from "../types"

const tNow = createT(channelsManageCatalog)

const secret = (name: string, label: string): ChannelSetupField => ({
    name,
    label,
    secret: true,
    required: true,
})

/** The secret fields a token update asks for when the backend declares none. */
const fallbackSecrets = (platform: ChannelPlatform): ChannelSetupField[] => {
    switch (platform) {
        case "telegram":
        case "discord":
            return [secret("bot_token", tNow("channels.manage.botToken"))]
        case "whatsapp":
            return [
                secret("access_token", tNow("channels.manage.accessToken")),
                secret("app_secret", tNow("channels.manage.appSecret")),
            ]
        case "slack":
            return [
                secret("bot_token", tNow("channels.manage.botUserOAuthToken")),
                secret("signing_secret", tNow("channels.manage.signingSecret")),
            ]
        case "teams":
            return [secret("client_secret", tNow("channels.manage.clientSecretValue"))]
    }
}

/** Replaces the secrets of a custom install. */
export const useChannelCredentials = (
    platform: ChannelPlatform,
    connectionId: string | null,
    actions: ChannelsActions,
) => {
    const t = useT(channelsManageCatalog)
    const toast = usePaneToast()
    const [open, setOpen] = useState(false)
    const [fields, setFields] = useState<ChannelSetupField[] | null>(null)
    const [values, setValues] = useState<Record<string, string>>({})
    const [saving, setSaving] = useState(false)
    const [rejected, setRejected] = useState(false)

    const start = async () => {
        setOpen(true)
        setRejected(false)
        if (fields) return
        try {
            const secrets = (await actions.loadSetup(platform)).fields.filter((f) => f.secret)
            setFields(secrets.length ? secrets : fallbackSecrets(platform))
        } catch {
            setFields(fallbackSecrets(platform))
        }
    }

    const cancel = () => {
        setOpen(false)
        setValues({})
        setRejected(false)
    }

    const change = (name: string, value: string) => {
        setValues((current) => ({...current, [name]: value}))
        setRejected(false)
    }

    const filled = (name: string) => Boolean(values[name]?.trim())
    // The backend keeps a secondary secret left empty, so only the token must be typed again.
    const valid =
        fields !== null && fields.every((f, index) => index > 0 || !f.required || filled(f.name))
    const dirty = open && Object.keys(values).some(filled)

    /** False when the platform refused them; the form keeps the typed values. */
    const save = async (): Promise<boolean> => {
        if (!connectionId || !fields || saving) return false
        setSaving(true)
        setRejected(false)
        try {
            const credentials: Record<string, string> = {}
            for (const {name} of fields) {
                const value = values[name]?.trim()
                if (value) credentials[name] = value
            }
            await actions.updateCredentials(connectionId, credentials)
        } catch {
            setRejected(true)
            return false
        } finally {
            setSaving(false)
        }
        cancel()
        toast.show({kind: "success", text: t("channels.manage.credentialsSaved")})
        // A good secret revives the connection; a stale status row is not worth an error.
        void actions.reload().catch(() => undefined)
        return true
    }

    return {
        open,
        start,
        cancel,
        fields,
        values,
        change,
        saving,
        rejected,
        dirty,
        canSave: dirty && valid,
        save,
    }
}

export type ChannelCredentials = ReturnType<typeof useChannelCredentials>
