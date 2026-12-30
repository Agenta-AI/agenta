import {useCallback, useEffect, useRef, useState} from "react"

import type {ChannelPeopleDirectory, ChannelPerson, ChannelsActions} from "../types"

// How long the search waits after the last key.
const SEARCH_DELAY_MS = 250
// How often it asks again while the workspace list loads, and after how many asks it slows down.
const LOADING_POLL_MS = 3000
const LOADING_POLLS = 20

/** Finds people for the list. `listedIds` go with every search: the answer says who left Slack. */
export const usePeopleSearch = ({
    connectionId,
    actions,
    query,
    live,
    listedIds,
}: {
    connectionId: string
    actions: ChannelsActions
    query: string
    /** False: one read of who wrote to the bot, and no search by text (Telegram). */
    live: boolean
    listedIds: readonly string[]
}) => {
    const text = live ? query : ""
    const [found, setFound] = useState<ChannelPerson[] | null>(null)
    const [directory, setDirectory] = useState<ChannelPeopleDirectory | null>(null)
    const [failed, setFailed] = useState<"search" | "refresh" | null>(null)
    const [searching, setSearching] = useState(true)
    const [refreshing, setRefreshing] = useState(false)
    const latestSearch = useRef(0)
    const polls = useRef(0)
    const listedKey = listedIds.join(",")

    const search = useCallback(async () => {
        const run = ++latestSearch.current
        try {
            const result = await actions.queryPeople(
                connectionId,
                text,
                listedKey ? listedKey.split(",") : undefined,
            )
            if (run !== latestSearch.current) return
            setFound(result.people)
            setDirectory(result.directory)
            setFailed(null)
        } catch {
            if (run !== latestSearch.current) return
            setFound([])
            setFailed("search")
        }
        setSearching(false)
    }, [actions, connectionId, text, listedKey])

    useEffect(() => {
        setSearching(true)
        const timer = setTimeout(() => void search(), live ? SEARCH_DELAY_MS : 0)
        return () => clearTimeout(timer)
    }, [search, live])

    // While Slack's list loads, ask again until it is there. Each answer, a failed one included,
    // sets `found`, which schedules the next ask.
    useEffect(() => {
        if (directory?.state !== "loading") {
            polls.current = 0
            return
        }
        // Slower after a while: a large workspace can take minutes to list.
        const wait = polls.current < LOADING_POLLS ? LOADING_POLL_MS : LOADING_POLL_MS * 5
        const timer = setTimeout(() => {
            polls.current += 1
            void search()
        }, wait)
        return () => clearTimeout(timer)
    }, [directory, found, search])

    const refresh = async () => {
        setRefreshing(true)
        // A search sent before the refresh must not overwrite its answer.
        latestSearch.current += 1
        setSearching(false)
        try {
            setDirectory(await actions.refreshPeople(connectionId))
            setFailed(null)
            polls.current = 0
        } catch {
            setFailed("refresh")
        } finally {
            setRefreshing(false)
        }
    }

    const retrySearch = () => {
        setSearching(true)
        void search()
    }

    return {found, directory, failed, searching, refreshing, refresh, retrySearch}
}

export type PeopleSearch = ReturnType<typeof usePeopleSearch>
