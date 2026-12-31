/** The sign-in flow for the app a `request_connection` call names; the caller answers the call. */
import {useCallback, useEffect, useRef, useState} from "react"

import {
    isConnectionValid,
    useToolIntegrationConnections,
    useToolIntegrationDetail,
    useToolsConnections,
} from "@agenta/entities/gatewayTool"
import {getAgentaApiUrl} from "@agenta/shared/api"
import {
    connectRequestRefs,
    type ClientToolMeta,
    type ConnectOutput,
} from "@agenta/shared/clientTools"

import {consentPopupFeatures} from "../shared/consentPopupFeatures"

import {prettyIntegration} from "./useIntegrationIdentity"

/** A sign-in with no result after 3 minutes stops, so the dock does not wait forever. */
export const CONNECT_TIMEOUT_MS = 180_000
/** Window-closed poll cadence, matching the settings ConnectModal. */
const POPUP_POLL_MS = 1000
/** How long Connect waits for the toolkit's real auth mode before it uses the agent's hint. */
const MODE_RESOLVE_TIMEOUT_MS = 8_000

export type {ConnectOutput}

/** Who owns the connection the flow makes. */
export type ConnectOwner = "user" | "project"

export type ConnectPhase = "idle" | "connecting" | "connected"

/** Why the last sign-in did not finish. `detail` is the server's own reason, when it gave one. */
export type ConnectProblem =
    | {kind: "blocked"}
    | {kind: "cancelled"}
    | {kind: "timeout"}
    | {kind: "failed"; detail: string | null}

/** The connect mode the toolkit supports; the agent's hint only when the catalog says nothing. */
export const resolveConnectMode = (
    hintedMode: "oauth" | "api_key",
    authSchemes: string[] | null | undefined,
): "oauth" | "api_key" => {
    if (!authSchemes || authSchemes.length === 0) return hintedMode
    const supportsOauth = authSchemes.includes("oauth")
    const supportsApiKey = authSchemes.includes("api_key")
    if (hintedMode === "oauth" && supportsOauth) return "oauth"
    if (hintedMode === "api_key" && supportsApiKey) return "api_key"
    if (supportsOauth) return "oauth"
    if (supportsApiKey) return "api_key"
    return hintedMode
}

/** The generic failure text earlier answers carried as their `reason`. */
export const GENERIC_CONNECT_ERROR = "Connection failed. Please try again."

/** The backend's own `detail` on a 4xx, else null (Fern's message is a status and body dump). */
export const connectErrorDetail = (err: unknown): string | null => {
    const statusCode = (err as {statusCode?: unknown} | null)?.statusCode
    const body = (err as {body?: unknown} | null)?.body
    const detail =
        body && typeof body === "object" ? (body as {detail?: unknown}).detail : undefined
    if (
        typeof statusCode === "number" &&
        statusCode >= 400 &&
        statusCode < 500 &&
        typeof detail === "string" &&
        detail
    ) {
        return detail
    }
    return null
}

/** The API origin the OAuth callback page posts from; null if it can't be resolved. */
const agentaApiOrigin = (): string | null => {
    try {
        const url = getAgentaApiUrl()
        if (!url) return null
        return new URL(url, typeof window !== "undefined" ? window.location.href : undefined).origin
    } catch {
        return null
    }
}

/** Connect waits for the toolkit's auth mode, but never for a missing key or past the bound. */
export const isConnectModeResolving = ({
    hasIntegrationKey,
    queryIsLoading,
    timedOut,
}: {
    hasIntegrationKey: boolean
    queryIsLoading: boolean
    timedOut: boolean
}): boolean => hasIntegrationKey && queryIsLoading && !timedOut

export const useConnectFlow = (meta: ClientToolMeta, owner?: ConnectOwner) => {
    const input = (meta.input ?? {}) as Record<string, unknown>
    const {integration, slug} = connectRequestRefs(input)
    const hintedMode = input.mode === "api_key" ? "api_key" : "oauth"
    const {integration: integrationDetail, isLoading: integrationDetailLoading} =
        useToolIntegrationDetail(integration)
    const [modeResolveTimedOut, setModeResolveTimedOut] = useState(false)
    useEffect(() => {
        if (!integration || !integrationDetailLoading) {
            setModeResolveTimedOut(false)
            return
        }
        const timer = window.setTimeout(() => setModeResolveTimedOut(true), MODE_RESOLVE_TIMEOUT_MS)
        return () => window.clearTimeout(timer)
    }, [integration, integrationDetailLoading])
    const modeResolving = isConnectModeResolving({
        hasIntegrationKey: !!integration,
        queryIsLoading: integrationDetailLoading,
        timedOut: modeResolveTimedOut,
    })
    const modeResolvingRef = useRef(modeResolving)
    modeResolvingRef.current = modeResolving
    const mode = resolveConnectMode(hintedMode, integrationDetail?.auth_schemes)
    // The catalog's name reads better ("Google Calendar"); the key covers the wait and no entry.
    const label = integrationDetail?.name || prettyIntegration(integration)
    const logo = integrationDetail?.logo ?? null
    // One window name per parked call: a shared name makes a second flow reuse the first window.
    const oauthWindowName = `tools_oauth_${meta.toolCallId}`

    const {handleCreate, handleRefresh, findBySlug, invalidate} = useToolsConnections(integration)

    const [phase, setPhase] = useState<ConnectPhase>("idle")
    const [problem, setProblem] = useState<ConnectProblem | null>(null)
    const popupRef = useRef<Window | null>(null)
    const redirectRef = useRef<string | null>(null)
    const cleanupRef = useRef<(() => void) | null>(null)

    const teardown = useCallback(() => {
        cleanupRef.current?.()
        cleanupRef.current = null
        popupRef.current = null
    }, [])
    useEffect(() => teardown, [teardown])

    const stop = useCallback(
        (next: ConnectPhase, nextProblem: ConnectProblem | null) => {
            teardown()
            setPhase(next)
            setProblem(nextProblem)
        },
        [teardown],
    )

    // Connected in another tab or in Settings: a valid row appears that was not there at first.
    const {connections, isLoading: connectionsLoading} = useToolIntegrationConnections(integration)
    const validNow = connections.some(
        (connection) => connection.slug === slug && isConnectionValid(connection),
    )
    const [validAtStart, setValidAtStart] = useState<boolean | null>(null)
    useEffect(() => {
        if (!connectionsLoading && validAtStart === null) setValidAtStart(validNow)
    }, [connectionsLoading, validAtStart, validNow])
    const connectedElsewhere = validAtStart === false && validNow && phase === "idle"

    /** Create the connection, open the sign-in window, and wait for its result. */
    const runConnect = useCallback(async () => {
        if (phase !== "idle" || modeResolvingRef.current) return
        setProblem(null)
        setPhase("connecting")
        // Opened inside the tap: WebKit blocks `window.open` after an await.
        const popup = window.open("", oauthWindowName, consentPopupFeatures(window))
        const closePopup = () => {
            try {
                popup?.close()
            } catch {
                // best effort
            }
        }
        const connected = () => {
            invalidate()
            stop("connected", null)
        }
        try {
            // Retry reuses the row an earlier attempt left: creating again is a 409.
            const existing = await findBySlug(slug, owner)
            if (existing?.id && isConnectionValid(existing)) {
                closePopup()
                connected()
                return
            }
            const result = existing?.id
                ? await handleRefresh(existing.id)
                : await handleCreate({slug, name: slug, mode}, owner)
            const redirectUrl =
                typeof result.connection?.data?.redirect_url === "string"
                    ? result.connection.data.redirect_url
                    : undefined
            if (!redirectUrl) {
                // No sign-in step (an api_key made inline): the connection exists.
                closePopup()
                connected()
                return
            }
            if (!popup) {
                stop("idle", {kind: "blocked"})
                return
            }
            popup.location.href = redirectUrl
            popupRef.current = popup
            redirectRef.current = redirectUrl

            const apiOrigin = agentaApiOrigin()
            let succeeded = false
            const onMessage = (event: MessageEvent) => {
                if (!apiOrigin || event.origin !== apiOrigin) return
                const data = event.data as {
                    type?: unknown
                    slug?: unknown
                    integration?: unknown
                } | null
                if (!data || data.type !== "tools:oauth:complete") return
                // Each flow ends only on its own completion; a callback without identity is legacy.
                if (typeof data.slug === "string" && data.slug !== slug) return
                if (
                    typeof data.slug !== "string" &&
                    typeof data.integration === "string" &&
                    data.integration !== integration
                )
                    return
                succeeded = true
                connected()
            }
            window.addEventListener("message", onMessage)
            const poll = window.setInterval(() => {
                if (succeeded || !popupRef.current?.closed) return
                stop("idle", {kind: "cancelled"})
            }, POPUP_POLL_MS)
            const timeout = window.setTimeout(() => {
                if (!succeeded) stop("idle", {kind: "timeout"})
            }, CONNECT_TIMEOUT_MS)
            cleanupRef.current = () => {
                window.removeEventListener("message", onMessage)
                window.clearInterval(poll)
                window.clearTimeout(timeout)
                try {
                    popupRef.current?.close()
                } catch {
                    // best effort
                }
            }
        } catch (err) {
            closePopup()
            stop("idle", {kind: "failed", detail: connectErrorDetail(err)})
        }
    }, [
        phase,
        oauthWindowName,
        invalidate,
        stop,
        findBySlug,
        slug,
        owner,
        handleRefresh,
        handleCreate,
        mode,
        integration,
    ])

    /** Stop waiting for the sign-in window; Connect is ready again. */
    const cancel = useCallback(() => {
        if (phase === "connecting") stop("idle", null)
    }, [phase, stop])

    /** Open the sign-in window again, for one that got lost behind other windows. */
    const reopen = useCallback(() => {
        const url = redirectRef.current
        if (phase !== "connecting" || !url) return
        const popup = window.open(url, oauthWindowName, consentPopupFeatures(window))
        if (popup) popupRef.current = popup
    }, [phase, oauthWindowName])

    return {
        integration,
        slug,
        label,
        logo,
        phase,
        problem,
        connectedElsewhere,
        /** The toolkit's auth mode is still being looked up: Connect waits. */
        modeResolving,
        runConnect,
        cancel,
        reopen,
    }
}
