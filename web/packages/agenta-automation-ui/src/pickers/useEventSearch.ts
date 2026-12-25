import {useEffect, useState} from "react"

import {triggerEventsSearchAtom} from "@agenta/entities/gatewayTrigger"
import {useSetAtom} from "jotai"

/** The search over an app's events: the rows follow it at once, the server 200ms later. */
export const useEventSearch = () => {
    const [search, setSearch] = useState("")
    const setQuery = useSetAtom(triggerEventsSearchAtom)
    useEffect(() => {
        const timer = setTimeout(() => setQuery(search.trim()), 200)
        return () => clearTimeout(timer)
    }, [search, setQuery])
    // One atom for every reader of the catalog: the next one starts with no search.
    useEffect(() => () => setQuery(""), [setQuery])
    return [search, setSearch] as const
}
