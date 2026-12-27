import {useCallback, useEffect, useState} from "react"

import type {ChannelsActions} from "../types"

/** The link that adds a Discord bot to a server. `connectionId` null: no link to read. */
export const useDiscordInvite = (connectionId: string | null, actions: ChannelsActions) => {
    const [url, setUrl] = useState<string | null>(null)
    const [failed, setFailed] = useState(false)
    const [loading, setLoading] = useState(false)
    const reload = useCallback(async () => {
        if (!connectionId) return
        setLoading(true)
        const next = await actions.discordInviteUrl(connectionId).catch(() => null)
        setUrl(next)
        setFailed(!next)
        setLoading(false)
    }, [actions, connectionId])
    useEffect(() => {
        void reload()
    }, [reload])
    return {
        url: connectionId ? url : null,
        failed: Boolean(connectionId) && failed,
        retrying: failed && loading,
        reload,
    }
}

export type DiscordInvite = ReturnType<typeof useDiscordInvite>
