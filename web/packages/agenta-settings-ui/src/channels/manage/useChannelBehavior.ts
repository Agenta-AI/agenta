import {useCallback, useEffect, useRef, useState} from "react"

import {useT} from "@agenta/i18n"
import channelsActionsCatalog from "@agenta/i18n/catalogs/channels.actions"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {usePaneToast} from "@agenta/ui/pane"

import type {ChannelBehaviorState, ChannelPlatform, ChannelsActions} from "../types"

export type BehaviorKey = "dm" | "group"

/** Where the agent answers. The switches and the Advanced choice write one rule set, one save at a time. */
export const useChannelBehavior = (
    platform: ChannelPlatform,
    connectionId: string | null,
    actions: ChannelsActions,
) => {
    const t = useT(channelsActionsCatalog, commonCatalog)
    const toast = usePaneToast()
    const [behavior, setBehavior] = useState<ChannelBehaviorState | null>(null)
    const [failed, setFailed] = useState(false)
    const [loading, setLoading] = useState(false)
    const [saving, setSaving] = useState<BehaviorKey | "channels" | null>(null)

    const reload = useCallback(async () => {
        if (!connectionId) return
        setLoading(true)
        try {
            setBehavior(await actions.readBehavior(platform, connectionId))
            setFailed(false)
        } catch {
            setBehavior(null)
            setFailed(true)
        } finally {
            setLoading(false)
        }
    }, [actions, connectionId, platform])

    useEffect(() => {
        void reload()
    }, [reload])

    /** Writes, then reads again: a refused or partial write shows what the backend holds. */
    const write = async (key: BehaviorKey | "channels", next: ChannelBehaviorState) => {
        if (!connectionId || saving !== null) return
        setSaving(key)
        try {
            await actions.writeBehavior(platform, connectionId, next)
        } finally {
            await reload()
            setSaving(null)
        }
    }

    const toggle = async (key: BehaviorKey, value: boolean) => {
        if (!behavior || saving !== null) return
        const next = {...behavior, [key]: value}
        setBehavior(next)
        try {
            await write(key, next)
        } catch {
            toast.show({
                id: `channel-behavior-${connectionId}`,
                kind: "error",
                text: t("channels.actions.saveSettingFailed"),
                action: {
                    label: t("common.retry"),
                    onSelect: () => void latest.current.toggle(key, value),
                },
            })
        }
    }
    // Retry runs later, on the state of then.
    const latest = useRef({toggle})
    latest.current = {toggle}

    /** Rejects when the backend refuses the choice. */
    const saveChannels = async (spaceIds: string[] | null) => {
        if (behavior) await write("channels", {...behavior, spaceIds})
    }

    return {behavior, failed, retrying: failed && loading, saving, reload, toggle, saveChannels}
}

export type ChannelBehaviorControl = ReturnType<typeof useChannelBehavior>
