/**
 * Where the auth gate should send you, given the session verdict and where you are. It routes
 * both ways: a session confirmed while you sit on /auth is sent back, so a transient 401 cannot
 * strand a valid session on the sign-in page.
 */
export type SessionVerdict = "ok" | "unauthenticated" | "unknown"

/** The OIDC callback completes the sign-in itself; forwarding out of it would abort the exchange. */
const isCallbackRoute = (pathname: string) => pathname.startsWith("/auth/callback")

export const isAuthRoute = (pathname: string) => pathname.startsWith("/auth")

/** A reset link is for whoever holds it, signed in or not; the page must not move them. */
const isResetPasswordRoute = (pathname: string) => pathname.startsWith("/auth/reset-password")

/** The route to replace with, or null to stay put. */
export const authRedirectTarget = (verdict: SessionVerdict, pathname: string): string | null => {
    if (isCallbackRoute(pathname) || isResetPasswordRoute(pathname)) return null
    if (verdict === "unauthenticated") return isAuthRoute(pathname) ? null : "/auth"
    // A confirmed session while sitting on the sign-in page: hand back to the root resolver, which
    // knows the remembered workspace/project pair. Only from a CONFIRMED verdict — "unknown" is
    // the first load, before any answer, and must not move anyone.
    if (verdict === "ok") return isAuthRoute(pathname) ? "/" : null
    return null
}

/** Whether the gate should be asking at all. It must keep asking on /auth — that is the only way a
 * stale or wrong verdict gets corrected — but never during the callback exchange. */
export const shouldCheckSession = (pathname: string) => !isCallbackRoute(pathname)
