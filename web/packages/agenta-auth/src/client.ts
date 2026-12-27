import {isMcpRelayUrl} from "@agenta/shared/api"
import {
    MOBILE_AUTH_CALLBACK_COOKIE,
    MOBILE_AUTH_CALLBACK_MAX_AGE,
} from "@agenta/shared/utils/mobileGate"
import SuperTokens from "supertokens-web-js"
import EmailPassword from "supertokens-web-js/recipe/emailpassword"
import Passwordless from "supertokens-web-js/recipe/passwordless"
import Session from "supertokens-web-js/recipe/session"
import ThirdParty from "supertokens-web-js/recipe/thirdparty"

import {AUTH_FAILURE_COPY, classifyAuthFailure, type AuthFailure} from "./authError"
import {describeCreateCode, describeResendCode} from "./otpMachine"
import {authApiUrl, authEnv} from "./runtime"
import {SIGNUPS_PAUSED_MESSAGE} from "./signupsPaused"
import {readAuthRejection} from "./turnstile"

/**
 * Headless SuperTokens client (supertokens-web-js — same 0.16.x the desktop's
 * supertokens-auth-react wraps). appInfo mirrors web/oss/src/config/appInfo.ts
 * exactly (apiDomain + "/api/auth"), so every app shares the one cookie session
 * against the same backend. The API host and env come from configureAuth().
 *
 * All four recipes are registered unconditionally: unlike the desktop's
 * auth-react config, recipe registration here only decides which client
 * functions exist, never what the UI shows — the sign-in screen gates that on
 * the env flags (./config).
 */
let initialized = false

export function ensureAuthInit(): void {
    if (initialized || typeof window === "undefined") return
    SuperTokens.init({
        appInfo: {
            appName: "agenta",
            apiDomain: authApiUrl(),
            apiBasePath: "/api/auth",
        },
        recipeList: [
            Session.init({
                override: {
                    functions: (original) => ({
                        ...original,
                        // The MCP relay is the one route under this domain where a 401 is not
                        // ours. See `isMcpRelayUrl`: refreshing and retrying somebody else's
                        // refused API key ten times is what stopped the rejected-key screen
                        // from ever being reached (D175). Both apps render that sheet, so
                        // both exclude the route.
                        shouldDoInterceptionBasedOnUrl: (url, apiDomain, cookieDomain) =>
                            isMcpRelayUrl(url)
                                ? false
                                : original.shouldDoInterceptionBasedOnUrl(
                                      url,
                                      apiDomain,
                                      cookieDomain,
                                  ),
                    }),
                },
            }),
            EmailPassword.init(),
            Passwordless.init(),
            ThirdParty.init(),
        ],
    })
    initialized = true
}

/* ------------------------------- email OTP -------------------------------- */

/**
 * Stamp the open attempt with the host it was opened against. A stored attempt carries no
 * region, so a stale one from another host would resume the OTP screen with an unusable
 * device id — `getPasswordlessAttemptState` reads this back to tell resume from clear.
 */
async function tagAttemptWithHost(): Promise<void> {
    try {
        const attemptInfo = await Passwordless.getLoginAttemptInfo()
        if (!attemptInfo) return
        await Passwordless.setLoginAttemptInfo({
            attemptInfo: {...attemptInfo, agentaApiUrl: authApiUrl()},
        })
    } catch (error) {
        console.error("Failed to tag passwordless login attempt:", error)
    }
}

/** Send a one-time code to `email` and open a login attempt. */
export async function requestEmailCode(
    email: string,
): Promise<{kind: "ok"} | {kind: "failed"; message: string}> {
    ensureAuthInit()
    try {
        const outcome = describeCreateCode(await Passwordless.createCode({email}))
        if (outcome.kind === "ok") await tagAttemptWithHost()
        return outcome
    } catch (error) {
        const rejection = await readAuthRejection(error)
        if (rejection) return {kind: "failed", message: rejection}
        return {kind: "failed", message: AUTH_FAILURE_COPY[classifyAuthFailure(error)]}
    }
}

/** Re-send the code for the open attempt. A rejection (too many requests) keeps the attempt open. */
export async function resendEmailCode(): Promise<
    {kind: "ok"} | {kind: "failed"; message: string} | {kind: "restart"; message: string}
> {
    ensureAuthInit()
    try {
        return describeResendCode(await Passwordless.resendCode())
    } catch (error) {
        const rejection = await readAuthRejection(error)
        if (rejection) return {kind: "failed", message: rejection}
        // A transport failure says nothing about the code, so the attempt stays open.
        return {kind: "failed", message: AUTH_FAILURE_COPY[classifyAuthFailure(error)]}
    }
}

/** Drop the open attempt (back-to-email, or after an unrecoverable failure). */
export async function clearEmailCodeAttempt(): Promise<void> {
    ensureAuthInit()
    try {
        await Passwordless.clearLoginAttemptInfo()
    } catch {
        // Nothing to clear is not an error.
    }
}

/* ------------------------------ OIDC / social ----------------------------- */

/**
 * Web origin the providers' redirect URIs are registered against. Byte-identical
 * to the desktop's expression (web/oss/src/components/pages/auth/SocialAuth) —
 * the redirect URI we hand SuperTokens must match the registered one exactly.
 */
function getRegisteredWebUrl(): string {
    return authEnv("NEXT_PUBLIC_AGENTA_WEB_URL") || authEnv("NEXT_PUBLIC_AGENTA_API_URL")
}

/** The ONE redirect URI registered with each provider — always the desktop path. */
function providerRedirectUri(providerId: string): string {
    return `${getRegisteredWebUrl()}/auth/callback/${providerId}`
}

/** Where the mobile app wants to resume once the code is exchanged. */
function mobileCallbackUri(providerId: string): string {
    return `${getRegisteredWebUrl()}/m/auth/callback/${providerId}`
}

function markMobileAuthCallback(): void {
    document.cookie = `${MOBILE_AUTH_CALLBACK_COOKIE}=1; path=/; max-age=${MOBILE_AUTH_CALLBACK_MAX_AGE}; samesite=lax`
}

export function clearMobileAuthCallbackMark(): void {
    if (typeof document === "undefined") return
    document.cookie = `${MOBILE_AUTH_CALLBACK_COOKIE}=; path=/; max-age=0; samesite=lax`
}

/**
 * Start an OIDC sign-in. The provider redirects to the registered DESKTOP URI;
 * the cookie tells the desktop gate to forward that landing to /m/auth/callback,
 * where completeOidcSignIn finishes the exchange against the same-origin
 * sessionStorage OAuth state. No new redirect URI has to be registered.
 */
export async function startOidcSignIn(providerId: string): Promise<{kind: "error"} | never> {
    ensureAuthInit()
    try {
        const authUrl = await ThirdParty.getAuthorisationURLWithQueryParamsAndSetState({
            thirdPartyId: providerId,
            frontendRedirectURI: mobileCallbackUri(providerId),
            redirectURIOnProviderDashboard: providerRedirectUri(providerId),
        })
        markMobileAuthCallback()
        window.location.assign(authUrl)
        return await new Promise<never>(() => {
            /* navigating away — never settles */
        })
    } catch {
        clearMobileAuthCallbackMark()
        return {kind: "error"}
    }
}

export type OidcCallbackOutcome =
    | {kind: "ok"; createdNewUser: boolean}
    | {kind: "failed"; message: string}

/** Finish the redirect flow: verify state, exchange the code, set the session. */
export async function completeOidcSignIn(): Promise<OidcCallbackOutcome> {
    ensureAuthInit()
    clearMobileAuthCallbackMark()
    try {
        const result = await ThirdParty.signInAndUp()
        if (result.status === "OK") return {kind: "ok", createdNewUser: result.createdNewRecipeUser}
        if (result.status === "SIGN_IN_UP_NOT_ALLOWED")
            return {kind: "failed", message: result.reason}
        return {
            kind: "failed",
            message: "That provider did not share an email. Try another sign-in method.",
        }
    } catch (error) {
        const rejection = await readAuthRejection(error)
        return {kind: "failed", message: rejection ?? "Sign-in could not be completed. Try again."}
    }
}

/**
 * Attempt a cookie-based session refresh. Resolves false when there is no
 * refresh token or the backend rejects it — the caller's signed-out verdict
 * stands. Never throws (network failure counts as "not refreshed").
 */
/**
 * The signed-in session's access token, or `null` when there is no session.
 *
 * For callers that send an explicit `Authorization` header rather than rely on the cookie (the
 * playground's run requests). The project rides the `project_id` query param either way: the API
 * honours it for a cookie session too.
 */
export async function getAccessToken(): Promise<string | null> {
    if (typeof window === "undefined") return null
    ensureAuthInit()
    try {
        if (!(await Session.doesSessionExist())) return null
        return (await Session.getAccessToken()) ?? null
    } catch {
        return null
    }
}

/** What a refresh attempt actually established. */
export type RefreshOutcome = "refreshed" | "signed-out" | "unreachable"

/**
 * Refresh the session and report WHICH of the three things happened.
 *
 * The distinction matters because "we could not reach the backend" is not a verdict about the
 * user. Collapsing it into a plain false made a momentarily unavailable API look exactly like a
 * revoked session, and a caller that signs out on false then strands a perfectly valid session.
 */
export async function refreshSessionOutcome(): Promise<RefreshOutcome> {
    if (typeof window === "undefined") return "unreachable"
    ensureAuthInit()
    try {
        // Resolves false only when the session is genuinely gone; a transport failure THROWS.
        return (await Session.attemptRefreshingSession()) ? "refreshed" : "signed-out"
    } catch {
        return "unreachable"
    }
}

export async function tryRefreshSession(): Promise<boolean> {
    return (await refreshSessionOutcome()) === "refreshed"
}

/* ── detailed email/password outcomes (the desktop sign-in-or-up tree needs the branches) ── */

export interface AuthUserPayload {
    user?: {loginMethods?: unknown[]}
    createdNewRecipeUser?: boolean
}

export type EmailPasswordDetailedOutcome =
    | ({kind: "ok"} & AuthUserPayload)
    | {kind: "wrong-credentials"}
    | {kind: "field-error"; message: string; emailExists: boolean}
    | {kind: "not-allowed"; message: string}
    | {kind: "error"; failure: AuthFailure}

const FIELDS = (email: string, password: string) => [
    {id: "email", value: email},
    {id: "password", value: password},
]

export async function signInDetailed(
    email: string,
    password: string,
): Promise<EmailPasswordDetailedOutcome> {
    ensureAuthInit()
    try {
        const response = await EmailPassword.signIn({formFields: FIELDS(email, password)})
        if (response.status === "OK") return {kind: "ok", user: response.user}
        if (response.status === "WRONG_CREDENTIALS_ERROR") return {kind: "wrong-credentials"}
        if (response.status === "FIELD_ERROR")
            return {
                kind: "field-error",
                message: response.formFields[0]?.error ?? "Invalid email or password.",
                emailExists: false,
            }
        return {
            kind: "not-allowed",
            message:
                response.reason === SIGNUPS_PAUSED_MESSAGE
                    ? response.reason
                    : "You need to be invited by the organization owner to gain access.",
        }
    } catch (error) {
        const rejection = await readAuthRejection(error)
        if (rejection) return {kind: "not-allowed", message: rejection}
        return {kind: "error", failure: classifyAuthFailure(error)}
    }
}

export async function signUpDetailed(
    email: string,
    password: string,
): Promise<EmailPasswordDetailedOutcome> {
    ensureAuthInit()
    try {
        const response = await EmailPassword.signUp({formFields: FIELDS(email, password)})
        if (response.status === "OK")
            return {kind: "ok", user: response.user, createdNewRecipeUser: true}
        if (response.status === "FIELD_ERROR") {
            const emailExists = response.formFields.some((field) =>
                field.error.toLowerCase().includes("already exists"),
            )
            return {
                kind: "field-error",
                message: response.formFields[0]?.error ?? "Unable to sign up",
                emailExists,
            }
        }
        return {
            kind: "not-allowed",
            message:
                response.reason ||
                "You need to be invited by the organization owner to gain access.",
        }
    } catch (error) {
        const rejection = await readAuthRejection(error)
        if (rejection) return {kind: "not-allowed", message: rejection}
        return {kind: "error", failure: classifyAuthFailure(error)}
    }
}

/* ── password reset (the link carries the token; SuperTokens reads it from the URL) ── */

export type ResetPasswordOutcome =
    | {kind: "ok"}
    | {kind: "invalid-link"}
    | {kind: "field-error"; message: string}
    | {kind: "error"; failure: AuthFailure}

export async function submitNewPasswordDetailed(password: string): Promise<ResetPasswordOutcome> {
    ensureAuthInit()
    try {
        const response = await EmailPassword.submitNewPassword({
            formFields: [{id: "password", value: password}],
        })
        if (response.status === "OK") return {kind: "ok"}
        if (response.status === "RESET_PASSWORD_INVALID_TOKEN_ERROR") return {kind: "invalid-link"}
        return {
            kind: "field-error",
            message: response.formFields[0]?.error ?? "Choose a different password.",
        }
    } catch (error) {
        return {kind: "error", failure: classifyAuthFailure(error)}
    }
}

/* ── detailed OTP consume (attempts left / expired need their own copy on the form) ── */

export type OtpDetailedOutcome =
    | ({kind: "ok"} & AuthUserPayload)
    | {kind: "incorrect"; attemptsLeft: number}
    | {kind: "expired"}
    | {kind: "failed"; failure: AuthFailure}
    | {kind: "not-allowed"; message: string}
    | {kind: "restart"}

export async function submitEmailCodeDetailed(code: string): Promise<OtpDetailedOutcome> {
    ensureAuthInit()
    try {
        const response = await Passwordless.consumeCode({userInputCode: code})
        if (response.status === "OK")
            // consumeCode reports whether this code created the user or signed an
            // existing one in — a returning user must not read as a fresh signup.
            return {
                kind: "ok",
                user: response.user,
                createdNewRecipeUser: response.createdNewRecipeUser,
            }
        if (response.status === "INCORRECT_USER_INPUT_CODE_ERROR")
            return {
                kind: "incorrect",
                attemptsLeft:
                    response.maximumCodeInputAttempts - response.failedCodeInputAttemptCount,
            }
        if (response.status === "EXPIRED_USER_INPUT_CODE_ERROR") return {kind: "expired"}
        if (
            response.status === "SIGN_IN_UP_NOT_ALLOWED" &&
            response.reason === SIGNUPS_PAUSED_MESSAGE
        )
            return {kind: "not-allowed", message: response.reason}
        return {kind: "restart"}
    } catch (error) {
        // Offline, rate-limited or a server error says nothing about the code, so the attempt stays open.
        const failure = classifyAuthFailure(error)
        if (failure === "unreachable" || failure === "rate-limited" || failure === "server")
            return {kind: "failed", failure}
        return {kind: "restart"}
    }
}

/** End the cookie session everywhere this origin is signed in. Never throws. */
export async function signOut(): Promise<void> {
    ensureAuthInit()
    try {
        await Session.signOut()
    } catch {
        // Already signed out (or offline) reads the same to the caller.
    }
}
