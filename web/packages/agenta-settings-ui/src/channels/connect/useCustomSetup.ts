import {useEffect, useRef, useState} from "react"

import {createT} from "@agenta/i18n"
import channelsConnectCatalog from "@agenta/i18n/catalogs/channels.connect"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {usePaneAnnounce} from "@agenta/ui/pane"

import {errorMessage, fieldPatternError, platformLabel} from "../helpers"
import type {ChannelConnection, ChannelPlatform, ChannelSetupField, ChannelsActions} from "../types"

const t = createT(channelsConnectCatalog, commonCatalog)

export interface CustomSetup {
    /** The declared fields. Null: they load, or they did not load (`failed`). */
    fields: ChannelSetupField[] | null
    failed: boolean
    loading: boolean
    retry: () => void
    values: Record<string, string>
    setValue: (name: string, value: string) => void
    /** Every required value is there and no value is wrong. */
    valid: boolean
    connecting: boolean
    /** Why the platform refused the last values. */
    rejection: string | null
    clearRejection: () => void
    connect: () => Promise<void>
}

/** The customer's own app or bot: the fields the backend declares, and the connect with them. */
export const useCustomSetup = ({
    platform,
    actions,
    enabled = true,
    onCreated,
    onRejected,
}: {
    platform: ChannelPlatform
    actions: ChannelsActions
    /** False while another method is open: its fields load the first time it opens. */
    enabled?: boolean
    onCreated: (connection: ChannelConnection | null) => Promise<void> | void
    onRejected?: (message: string) => void
}): CustomSetup => {
    const announce = usePaneAnnounce()
    const [fields, setFields] = useState<ChannelSetupField[] | null>(null)
    const [failed, setFailed] = useState(false)
    const [loading, setLoading] = useState(false)
    const [attempt, setAttempt] = useState(0)
    const [values, setValues] = useState<Record<string, string>>({})
    const [connecting, setConnecting] = useState(false)
    const [rejection, setRejection] = useState<string | null>(null)

    const loaded = fields !== null
    useEffect(() => {
        if (!enabled || loaded) return
        let cancelled = false
        setLoading(true)
        actions
            .loadSetup(platform)
            .then((info) => {
                if (cancelled) return
                setFields(info.fields)
                setFailed(false)
            })
            .catch(() => {
                if (!cancelled) setFailed(true)
            })
            .finally(() => {
                if (!cancelled) setLoading(false)
            })
        return () => {
            cancelled = true
        }
    }, [enabled, loaded, actions, platform, attempt])

    const alive = useRef(true)
    useEffect(() => {
        alive.current = true
        return () => {
            alive.current = false
        }
    }, [])

    // Read at the call: a Retry in a toast is older than the last edit.
    const latest = useRef({values, onCreated, onRejected})
    latest.current = {values, onCreated, onRejected}

    const connect = async () => {
        setConnecting(true)
        setRejection(null)
        announce(t("common.connecting"))
        try {
            const connection = await actions.connectCustom(platform, latest.current.values)
            if (alive.current) await latest.current.onCreated(connection)
        } catch (error) {
            if (!alive.current) return
            const message = errorMessage(
                error,
                t("channels.connect.credentialsRejected", {platform: platformLabel(platform)}),
            )
            setRejection(message)
            latest.current.onRejected?.(message)
        } finally {
            if (alive.current) setConnecting(false)
        }
    }

    return {
        fields,
        failed,
        loading,
        retry: () => setAttempt((current) => current + 1),
        values,
        setValue: (name, value) => setValues((current) => ({...current, [name]: value})),
        valid:
            !!fields?.length &&
            fields.every(
                (field) =>
                    (!field.required || !!values[field.name]?.trim()) &&
                    fieldPatternError(field, values[field.name] ?? "") === null,
            ),
        connecting,
        rejection,
        clearRejection: () => setRejection(null),
        connect,
    }
}
