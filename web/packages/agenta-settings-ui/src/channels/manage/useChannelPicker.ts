import {useRef, useState} from "react"

import type {ChannelSpaceCandidate, ChannelsActions} from "../types"

/** A discovered place's stable identity: its kind and platform address. */
export const candidateKey = (candidate: ChannelSpaceCandidate): string =>
    `${candidate.kind}:${JSON.stringify(candidate.externalLocator)}`

/** The "Add channels" level. Its last list stays, so it shows at once when the level opens again. */
export const useChannelPicker = (
    connectionId: string | null,
    actions: ChannelsActions,
    onAdded: () => Promise<void>,
) => {
    const [open, setOpen] = useState(false)
    const [candidates, setCandidates] = useState<ChannelSpaceCandidate[] | null>(null)
    const [failed, setFailed] = useState(false)
    const [listing, setListing] = useState(false)
    const [query, setQuery] = useState("")
    // By key, so a list that loads again keeps them checked.
    const [picked, setPicked] = useState<string[]>([])
    const [notAdded, setNotAdded] = useState<string[]>([])
    const [adding, setAdding] = useState(false)
    // Only the latest listing may replace the list: an add or a newer listing makes an older one stale.
    const listingRun = useRef(0)

    const list = async () => {
        if (!connectionId) return
        const run = ++listingRun.current
        setListing(true)
        try {
            const fresh = await actions.discoverSpaces(connectionId)
            if (run !== listingRun.current) return
            setCandidates(fresh)
            setFailed(false)
            // A channel checked in the kept list may be gone or added in the fresh one.
            const offered = new Set(fresh.filter((c) => !c.isConfigured).map(candidateKey))
            setPicked((current) => current.filter((key) => offered.has(key)))
        } catch {
            if (run === listingRun.current) setFailed(true)
        } finally {
            if (run === listingRun.current) setListing(false)
        }
    }

    const start = () => {
        if (!connectionId) return
        setOpen(true)
        setFailed(false)
        setQuery("")
        setPicked([])
        setNotAdded([])
        void list()
    }

    const toggle = (key: string, checked: boolean) =>
        setPicked((current) =>
            checked ? [...current.filter((k) => k !== key), key] : current.filter((k) => k !== key),
        )

    const add = async () => {
        const chosen = (candidates ?? []).filter((c) => picked.includes(candidateKey(c)))
        if (!connectionId || !chosen.length || adding) return
        setAdding(true)
        setNotAdded([])
        const refused: string[] = []
        for (const candidate of chosen) {
            try {
                await actions.addSpace(connectionId, candidate)
            } catch {
                refused.push(candidateKey(candidate))
            }
        }
        // The kept list shows on the next open, so it must not offer these again.
        const added = new Set(chosen.map(candidateKey).filter((key) => !refused.includes(key)))
        listingRun.current++
        setListing(false)
        setCandidates(
            (current) =>
                current?.map((c) =>
                    added.has(candidateKey(c)) ? {...c, isConfigured: true} : c,
                ) ?? current,
        )
        // The refused ones stay checked, so a retry adds only those.
        setPicked(refused)
        setNotAdded(refused)
        await onAdded()
        setAdding(false)
        if (refused.length) void list()
        else setOpen(false)
    }

    return {
        open,
        start,
        close: () => setOpen(false),
        candidates,
        failed,
        retrying: failed && listing,
        list,
        query,
        setQuery,
        picked,
        notAdded,
        toggle,
        adding,
        add,
    }
}

export type ChannelPicker = ReturnType<typeof useChannelPicker>
