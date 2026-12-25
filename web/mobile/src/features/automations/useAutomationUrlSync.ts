import {useEffect, useRef} from "react"

import {AUTOMATION_QUERY_PARAM, readQueryParam, replaceQueryParam} from "@agenta/shared/utils"
import {useAtomValue} from "jotai"

import {openAutomationAtom} from "./openAutomation"

/**
 * Mirrors the open automation view in `?automation=`: read once per `scope` when `ready`,
 * written on each change.
 */
export const useAutomationUrlSync = ({
    enabled,
    ready,
    scope,
    open,
}: {
    enabled: boolean
    /** Holds the read until the session's agent resolves. */
    ready: boolean
    /** The session the URL names. The page does not remount on a session switch, so a new one reads again. */
    scope: string
    open: (automationId: string) => void
}) => {
    const openId = useAtomValue(openAutomationAtom)
    const latestOpen = useRef(open)
    latestOpen.current = open

    const hydratedRef = useRef<string | null>(null)
    useEffect(() => {
        if (!enabled || !ready || hydratedRef.current === scope) return
        hydratedRef.current = scope
        const id = readQueryParam(AUTOMATION_QUERY_PARAM)
        if (id) latestOpen.current(id)
    }, [enabled, ready, scope])

    const prevIdRef = useRef<string | null>(null)
    useEffect(() => {
        // Not before the read: a view closing meanwhile would erase the next session's link.
        // Only on a change: a view left open from the last session is not written to this one.
        if (!enabled || !ready || openId === prevIdRef.current) return
        if (openId) replaceQueryParam(AUTOMATION_QUERY_PARAM, openId)
        else if (prevIdRef.current) replaceQueryParam(AUTOMATION_QUERY_PARAM, null)
        prevIdRef.current = openId
    }, [enabled, ready, openId])
}
