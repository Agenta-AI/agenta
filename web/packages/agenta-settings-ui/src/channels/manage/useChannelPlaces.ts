import {useCallback, useEffect, useState} from "react"

import {nameSpacesFrom} from "../actions"
import type {ChannelSpace, ChannelsActions} from "../types"

/** The places a connection answers in. `connectionId` null: nothing to read. */
export const useChannelPlaces = (connectionId: string | null, actions: ChannelsActions) => {
    const [spaces, setSpaces] = useState<ChannelSpace[] | null>(null)
    const [failed, setFailed] = useState(false)
    const [loading, setLoading] = useState(false)

    const reload = useCallback(async () => {
        if (!connectionId) return
        setLoading(true)
        let listed: ChannelSpace[]
        try {
            listed = await actions.listSpaces(connectionId)
        } catch {
            setSpaces(null)
            setFailed(true)
            return
        } finally {
            setLoading(false)
        }
        setFailed(false)
        setSpaces(listed)
        // A place first seen through a message has no stored name; discovery knows it.
        if (!listed.some((space) => space.unnamed)) return
        try {
            // Every place listed here is one the bot is in, so its own channel list has the names.
            const discovered = await actions.discoverSpaces(connectionId, {memberOnly: true})
            setSpaces(nameSpacesFrom(listed, discovered))
        } catch {
            /* keep the stand-in names */
        }
    }, [actions, connectionId])

    useEffect(() => {
        void reload()
    }, [reload])

    return {spaces, failed, retrying: failed && loading, reload}
}

export type ChannelPlaces = ReturnType<typeof useChannelPlaces>
