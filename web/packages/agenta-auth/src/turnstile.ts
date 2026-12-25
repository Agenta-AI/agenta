/**
 * Cloudflare Turnstile, the headless half. EE deployments make the API refuse every SuperTokens
 * auth POST (`/signin`, `/signup`, `/signinup`, `/signinup/code`) that carries no
 * `x-turnstile-token`, so each app that signs users in has to obtain a token from the widget
 * (@agenta/auth-ui) and stamp it on exactly those requests. The stamp travels through a fetch
 * patch rather than a SuperTokens pre-API hook because the auth-react wrapper on the desktop and
 * the web-js client on /m share only `window.fetch`.
 *
 * Reads env through the app-injected runtime, so it works wherever configureAuth() has run.
 */
import {authEnv} from "./runtime"

const TURNSTILE_AUTH_PATHS = new Set([
    "/api/auth/signin",
    "/api/auth/signup",
    "/api/auth/signinup",
    "/api/auth/signinup/code",
])

export const TURNSTILE_HEADER = "x-turnstile-token"

let pendingTurnstileToken: string | null = null
let fetchPatched = false

export const getTurnstileSiteKey = (): string => {
    // TEST: ENFORCE CHALLENGE
    // const siteKey = "3x00000000000000000000FF"
    // TEST: BYPASS CHALLENGE
    // const siteKey = "1x00000000000000000000AA"
    return authEnv("NEXT_PUBLIC_CLOUDFLARE_TURNSTILE_SITE_KEY").trim()
}

export const isTurnstileEnabled = (): boolean => Boolean(getTurnstileSiteKey())

export const setPendingTurnstileToken = (token: string | null): void => {
    pendingTurnstileToken = token?.trim() || null
}

export const clearPendingTurnstileToken = (): void => {
    pendingTurnstileToken = null
}

const shouldAttachTurnstileHeader = (request: Request): boolean => {
    try {
        const url = new URL(request.url, window.location.origin)
        return TURNSTILE_AUTH_PATHS.has(url.pathname.replace(/\/$/, ""))
    } catch {
        return false
    }
}

/**
 * Wrap `window.fetch` so the pending token rides on the guarded auth calls. Install BEFORE the
 * SuperTokens client initialises: its session recipe wraps fetch too, and this layer has to sit
 * underneath it so the header is on the request SuperTokens forwards.
 */
export const installTurnstileFetchPatch = (): void => {
    if (fetchPatched || typeof window === "undefined" || !isTurnstileEnabled()) {
        return
    }

    const originalFetch = window.fetch.bind(window)

    const patchedFetch: typeof window.fetch = async (input, init) => {
        const request = new Request(input, init)

        if (!pendingTurnstileToken || !shouldAttachTurnstileHeader(request)) {
            return originalFetch(request)
        }

        const headers = new Headers(request.headers)
        headers.set(TURNSTILE_HEADER, pendingTurnstileToken)

        return originalFetch(new Request(request, {headers}))
    }

    window.fetch = patchedFetch
    fetchPatched = true
}

/**
 * The API answers a missing or rejected Turnstile token with a 401 `{detail: {message}}`, and
 * too many sign-in code or sign-up requests with a 429 of the same shape, and a sign-in code
 * request it cannot count (its limit store is down) with a 503 of the same shape.
 * SuperTokens' client throws that Response as is, so this reads the message for the form to show.
 */
const AUTH_REJECTION_STATUSES = new Set([401, 429, 503])

export const readAuthRejection = async (error: unknown): Promise<string | null> => {
    if (!(error instanceof Response) || !AUTH_REJECTION_STATUSES.has(error.status)) return null
    try {
        const body = (await error.clone().json()) as {detail?: {message?: unknown}}
        const message = body?.detail?.message
        return typeof message === "string" && message ? message : null
    } catch {
        return null
    }
}
