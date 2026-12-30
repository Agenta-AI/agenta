import {useCallback, useEffect, useRef, useState} from "react"

import {useT} from "@agenta/i18n"
import channelsActionsCatalog from "@agenta/i18n/catalogs/channels.actions"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {usePaneToast} from "@agenta/ui/pane"

import type {
    ChannelPlatform,
    ChannelReadableChannel,
    ChannelsActions,
    ChannelToolSettings,
} from "../types"

type Change = Partial<ChannelToolSettings>

/** The toast of a setting that was not saved. Retry runs `again`. */
export const useSettingNotSaved = (connectionId: string) => {
    const t = useT(channelsActionsCatalog, commonCatalog)
    const toast = usePaneToast()
    return (again: () => void) =>
        toast.show({
            id: `channel-setting-${connectionId}`,
            kind: "error",
            text: t("channels.actions.saveSettingFailed"),
            action: {label: t("common.retry"), onSelect: again},
        })
}

/** What the agent's channel tools may do through this bot, and the channels it can be limited to. */
export const useToolSettings = (
    platform: ChannelPlatform,
    connectionId: string,
    actions: ChannelsActions,
) => {
    const notSaved = useSettingNotSaved(connectionId)
    const [settings, setSettings] = useState<ChannelToolSettings | null>(null)
    const [failed, setFailed] = useState(false)
    const [loading, setLoading] = useState(false)
    const [saving, setSaving] = useState<Change | null>(null)
    const [channels, setChannels] = useState<ChannelReadableChannel[] | null>(null)
    const [channelsFailed, setChannelsFailed] = useState(false)
    const [channelsLoading, setChannelsLoading] = useState(false)

    const reload = useCallback(async () => {
        setLoading(true)
        try {
            setSettings(await actions.readToolSettings(connectionId))
            setFailed(false)
        } catch {
            setSettings(null)
            setFailed(true)
        } finally {
            setLoading(false)
        }
    }, [actions, connectionId])

    const reloadChannels = useCallback(async () => {
        setChannelsLoading(true)
        try {
            setChannels(await actions.listReadableChannels(platform, connectionId))
            setChannelsFailed(false)
        } catch {
            setChannelsFailed(true)
        } finally {
            setChannelsLoading(false)
        }
    }, [actions, platform, connectionId])

    useEffect(() => {
        void reload()
        void reloadChannels()
    }, [reload, reloadChannels])

    const save = async (change: Change): Promise<boolean> => {
        if (!settings || saving) return false
        const next = {...settings, ...change}
        setSaving(change)
        try {
            await actions.writeToolSettings(connectionId, next)
            setSettings(next)
            return true
        } catch {
            // Show what the backend still holds, not what the refused save asked for.
            await reload()
            notSaved(() => void latest.current(change))
            return false
        } finally {
            setSaving(null)
        }
    }
    const latest = useRef(save)
    latest.current = save

    return {
        settings,
        failed,
        retrying: failed && loading,
        reload,
        saving,
        save,
        channels,
        channelsFailed,
        channelsRetrying: channelsFailed && channelsLoading,
        reloadChannels,
    }
}
