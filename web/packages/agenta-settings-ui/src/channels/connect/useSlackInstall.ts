import {useCallback, useEffect, useRef, useState} from "react"

import type {ChannelsActions} from "../types"

/** How long the wait for an install runs before giving up, ms. */
const INSTALL_TIMEOUT_MS = 5 * 60 * 1000

export type SlackInstallError = "start" | "unfinished" | "timeout"

export interface SlackInstall {
    /** The install runs: its page opens, or the wait for the new connection. */
    busy: boolean
    /** The install page, while the wait runs. */
    url: string | null
    /** This deployment has no hosted Slack app. */
    unavailable: boolean
    start: () => Promise<void>
    stop: () => void
}

/** The hosted install: opens Slack's page, then waits for a new connection to appear. */
export const useSlackInstall = ({
    actions,
    knownConnectionIds,
    pollIntervalMs,
    onInstalled,
    onError,
}: {
    actions: ChannelsActions
    /** Connected before this attempt; only another one is the new install. */
    knownConnectionIds: string[]
    pollIntervalMs: number
    onInstalled: () => Promise<void> | void
    onError: (error: SlackInstallError) => void
}): SlackInstall => {
    const [busy, setBusy] = useState(false)
    const [url, setUrl] = useState<string | null>(null)
    const [unavailable, setUnavailable] = useState(false)
    // Bumped by a stop, so a late answer of an older attempt changes nothing.
    const attempt = useRef(0)
    const known = useRef(knownConnectionIds)
    // The poll calls the latest callbacks without starting again on every render.
    const latest = useRef({onInstalled, onError})
    latest.current = {onInstalled, onError}

    const stop = useCallback(() => {
        attempt.current += 1
        setBusy(false)
        setUrl(null)
    }, [])
    useEffect(
        () => () => {
            attempt.current += 1
        },
        [],
    )

    const start = async () => {
        const mine = ++attempt.current
        setBusy(true)
        let next: string | null = null
        try {
            next = await actions.hostedSlackInstallUrl()
        } catch {
            if (mine !== attempt.current) return
            setBusy(false)
            latest.current.onError("start")
            return
        }
        if (mine !== attempt.current) return
        setUnavailable(!next)
        if (!next) {
            setBusy(false)
            return
        }
        // Opened after an await: a popup blocker may hold it, so the view also links to it.
        setUrl(next)
        window.open(next, "_blank", "noopener")
    }

    useEffect(() => {
        if (!url) return
        let cancelled = false
        let timer: ReturnType<typeof setTimeout> | undefined
        const deadline = Date.now() + INSTALL_TIMEOUT_MS
        const fail = (error: SlackInstallError) => {
            stop()
            latest.current.onError(error)
        }
        const tick = async () => {
            try {
                const connections = await actions.reload()
                if (cancelled) return
                const installed = (connections.allConnections ?? [connections.slack]).find(
                    (connection) =>
                        connection?.platform === "slack" &&
                        connection.connectionId &&
                        connection.kind === "hosted" &&
                        connection.status === "connected" &&
                        !known.current.includes(connection.connectionId),
                )
                if (installed?.connectionId) {
                    await actions.connectHere("slack", installed.connectionId)
                    await actions.reload()
                    if (cancelled) return
                    await latest.current.onInstalled()
                    if (!cancelled) stop()
                    return
                }
            } catch {
                if (!cancelled) fail("unfinished")
                return
            }
            if (Date.now() > deadline) fail("timeout")
            else timer = setTimeout(() => void tick(), pollIntervalMs)
        }
        timer = setTimeout(() => void tick(), pollIntervalMs)
        return () => {
            cancelled = true
            clearTimeout(timer)
        }
    }, [url, actions, pollIntervalMs, stop])

    return {busy, url, unavailable, start, stop}
}
