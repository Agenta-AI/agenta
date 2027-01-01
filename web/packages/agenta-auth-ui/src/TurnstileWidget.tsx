import {
    forwardRef,
    useCallback,
    useEffect,
    useImperativeHandle,
    useRef,
    useState,
    type ReactNode,
} from "react"

import {
    getTurnstileSiteKey,
    newSecurityCheckRun,
    recordSecurityCheckError,
    SECURITY_CHECK_RETRY_WINDOW_MS,
    SECURITY_CHECK_SCRIPT_RETRY_MS,
    type SecurityCheckFailure,
    type SecurityCheckFailureKind,
} from "@agenta/auth"
import {useT} from "@agenta/i18n"
import sharedCatalog from "@agenta/i18n/catalogs/auth.shared"
import {Button, cn} from "@agenta/ui/ui"

import {ERROR_TEXT_CLASS, STATUS_TEXT_CLASS} from "./classes"

const TURNSTILE_SCRIPT_ID = "agenta-turnstile-script"
const TURNSTILE_SCRIPT_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit"

let turnstileScriptPromise: Promise<void> | null = null

interface TurnstileRenderOptions {
    sitekey: string
    callback?: (token: string) => void
    theme?: "light" | "dark" | "auto"
    appearance?: "always" | "execute" | "interaction-only"
    "error-callback"?: (code?: string | number) => void
    "expired-callback"?: () => void
    "timeout-callback"?: () => void
    "before-interactive-callback"?: () => void
}

interface TurnstileApi {
    render: (container: HTMLElement, options: TurnstileRenderOptions) => string
    remove: (widgetId: string) => void
    reset: (widgetId: string) => void
}

declare global {
    interface Window {
        turnstile?: TurnstileApi
    }
}

export interface TurnstileWidgetHandle {
    refreshToken: () => Promise<string | null>
    reset: () => void
}

interface TurnstileWidgetProps {
    className?: string
    /** The check failed for the person: the tries are used up, or a new try cannot pass. */
    onFailure?: (failure: SecurityCheckFailure) => void
    onTokenChange: (token: string | null) => void
    /** Say that the check runs from the start, for a page that shows nothing else. */
    showProgress?: boolean
    /** Another way forward, shown under "Try again" when the check failed. */
    failureAction?: ReactNode
}

type WidgetView =
    | {phase: "checking" | "retrying" | "passed"}
    | {phase: "failed"; failure: SecurityCheckFailure}

const CHECKING: WidgetView = {phase: "checking"}

const FAILURE_TEXT_KEY = {
    rejected: "auth.shared.securityCheckRejected",
    notLoaded: "auth.shared.securityCheckNotLoaded",
    clock: "auth.shared.securityCheckClock",
    timeout: "auth.shared.securityCheckTimeout",
    unavailable: "auth.shared.securityCheckUnavailable",
} as const satisfies Record<SecurityCheckFailureKind, string>

const loadTurnstileScript = () => {
    if (typeof window === "undefined") {
        return Promise.resolve()
    }

    if (window.turnstile) {
        return Promise.resolve()
    }

    if (turnstileScriptPromise) {
        return turnstileScriptPromise
    }

    turnstileScriptPromise = new Promise<void>((resolve, reject) => {
        const existingScript = document.getElementById(
            TURNSTILE_SCRIPT_ID,
        ) as HTMLScriptElement | null

        if (existingScript) {
            existingScript.addEventListener("load", () => resolve(), {once: true})
            existingScript.addEventListener("error", () => reject(new Error("load error")), {
                once: true,
            })
            return
        }

        const script = document.createElement("script")
        script.id = TURNSTILE_SCRIPT_ID
        script.src = TURNSTILE_SCRIPT_SRC
        script.async = true
        script.defer = true
        script.onload = () => resolve()
        script.onerror = () => reject(new Error("load error"))
        document.head.appendChild(script)
    }).catch((err) => {
        turnstileScriptPromise = null
        document.getElementById(TURNSTILE_SCRIPT_ID)?.remove()
        throw err
    })

    return turnstileScriptPromise
}

/**
 * The Cloudflare widget, with its own progress and failure text.
 *
 * One error is not a failure. Cloudflare tries again by itself while the widget stays on the
 * page, so the widget stays until a token arrives or the tries are used up (see
 * `recordSecurityCheckError`). When the check fails, the widget is removed, so that no late
 * token can arrive behind the failure text, and "Try again" starts a new widget in place.
 */
const TurnstileWidget = forwardRef<TurnstileWidgetHandle, TurnstileWidgetProps>(
    ({className, onFailure, onTokenChange, showProgress = false, failureAction}, ref) => {
        const t = useT(sharedCatalog)
        const siteKey = getTurnstileSiteKey()
        const containerRef = useRef<HTMLDivElement | null>(null)
        const widgetIdRef = useRef<string | null>(null)
        const onFailureRef = useRef(onFailure)
        const onTokenChangeRef = useRef(onTokenChange)
        const pendingTokenResolverRef = useRef<((token: string | null) => void) | null>(null)
        const pendingTokenRejecterRef = useRef<((error: Error) => void) | null>(null)
        // Starts the count of errors again, for a challenge that this component asked for.
        const restartRunRef = useRef<(() => void) | null>(null)
        const phaseRef = useRef<WidgetView["phase"]>("checking")
        const [view, setView] = useState<WidgetView>(CHECKING)
        // Each "Try again" is a new attempt: the effect below removes the old widget and renders one.
        const [attempt, setAttempt] = useState(0)

        const show = useCallback((next: WidgetView) => {
            phaseRef.current = next.phase
            setView(next)
        }, [])

        useEffect(() => {
            onFailureRef.current = onFailure
        }, [onFailure])

        useEffect(() => {
            onTokenChangeRef.current = onTokenChange
        }, [onTokenChange])

        const clearPendingTokenRequest = () => {
            pendingTokenResolverRef.current = null
            pendingTokenRejecterRef.current = null
        }

        const rejectPendingTokenRequest = (message: string) => {
            if (pendingTokenRejecterRef.current) {
                pendingTokenRejecterRef.current(new Error(message))
            }

            clearPendingTokenRequest()
        }

        useImperativeHandle(
            ref,
            () => ({
                refreshToken: () => {
                    if (!widgetIdRef.current || !window.turnstile) {
                        return Promise.resolve(null)
                    }

                    clearPendingTokenRequest()

                    return new Promise<string | null>((resolve, reject) => {
                        pendingTokenResolverRef.current = resolve
                        pendingTokenRejecterRef.current = reject
                        onTokenChangeRef.current(null)
                        restartRunRef.current?.()
                        window.turnstile?.reset(widgetIdRef.current!)
                    })
                },
                reset: () => {
                    if (widgetIdRef.current && window.turnstile) {
                        rejectPendingTokenRequest("Turnstile token refresh was cancelled.")
                        onTokenChangeRef.current(null)
                        restartRunRef.current?.()
                        window.turnstile.reset(widgetIdRef.current)
                    }
                },
            }),
            [],
        )

        useEffect(() => {
            if (!siteKey || !containerRef.current || typeof window === "undefined") {
                return
            }

            // False once this attempt is over. A callback of a removed widget does nothing.
            let live = true
            let windowTimer: ReturnType<typeof setTimeout> | undefined
            let scriptTimer: ReturnType<typeof setTimeout> | undefined
            const run = newSecurityCheckRun()

            const restartRun = () => {
                clearTimeout(windowTimer)
                windowTimer = undefined
                Object.assign(run, newSecurityCheckRun())
            }

            const stop = () => {
                live = false
                clearTimeout(windowTimer)
                clearTimeout(scriptTimer)
                restartRunRef.current = null
                if (widgetIdRef.current && window.turnstile) {
                    window.turnstile.remove(widgetIdRef.current)
                }
                widgetIdRef.current = null
            }

            const fail = (failure: SecurityCheckFailure) => {
                if (!live) return
                stop()
                onTokenChangeRef.current(null)
                rejectPendingTokenRequest("Turnstile challenge failed.")
                show({phase: "failed", failure})
                onFailureRef.current?.(failure)
            }

            const handleError = (code?: string | number) => {
                if (!live) return
                onTokenChangeRef.current(null)
                const failure = recordSecurityCheckError(run, code, Date.now())
                if (failure) {
                    fail(failure)
                    return
                }
                show({phase: "retrying"})
                windowTimer ??= setTimeout(
                    () => fail(run.last ?? {kind: "rejected", code: null}),
                    SECURITY_CHECK_RETRY_WINDOW_MS,
                )
            }

            const handleToken = (token: string) => {
                if (!live) return
                restartRun()
                show({phase: "passed"})
                onTokenChangeRef.current(token)
                if (pendingTokenResolverRef.current) {
                    pendingTokenResolverRef.current(token)
                    clearPendingTokenRequest()
                }
            }

            // The widget gets a new token by itself after an expiry. Until then there is none.
            const handleExpired = () => {
                if (!live) return
                onTokenChangeRef.current(null)
                show(CHECKING)
            }

            // A challenge that the person must answer has Cloudflare's own time limit. The
            // time for the automatic tries must not end the check while the person answers.
            const handleInteractive = () => {
                if (!live) return
                clearTimeout(windowTimer)
                windowTimer = undefined
            }

            const render = () => {
                if (!live || !containerRef.current || widgetIdRef.current) {
                    return
                }
                // The script loaded but gave the page nothing, as a blocker's empty copy does.
                if (!window.turnstile) {
                    fail({kind: "notLoaded", code: null})
                    return
                }
                try {
                    const widgetId = window.turnstile.render(containerRef.current, {
                        sitekey: siteKey,
                        theme: "auto",
                        callback: handleToken,
                        // No return value: the widget then tries again and logs the code.
                        "error-callback": (code) => handleError(code),
                        "expired-callback": handleExpired,
                        "timeout-callback": () => fail({kind: "timeout", code: null}),
                        "before-interactive-callback": handleInteractive,
                    })
                    // The check can fail inside `render`. Its widget must not stay behind.
                    if (!live) {
                        window.turnstile.remove(widgetId)
                        return
                    }
                    widgetIdRef.current = widgetId
                    restartRunRef.current = () => {
                        restartRun()
                        show(CHECKING)
                    }
                } catch {
                    fail({kind: "unavailable", code: null})
                }
            }

            const load = (retriesLeft: number) => {
                loadTurnstileScript()
                    .then(render)
                    .catch(() => {
                        if (!live) return
                        if (retriesLeft > 0) {
                            scriptTimer = setTimeout(
                                () => load(retriesLeft - 1),
                                SECURITY_CHECK_SCRIPT_RETRY_MS,
                            )
                        } else {
                            fail({kind: "notLoaded", code: null})
                        }
                    })
            }

            load(1)

            return () => {
                stop()
                rejectPendingTokenRequest("Turnstile token refresh was cancelled.")
            }
        }, [siteKey, attempt, show])

        const retry = useCallback(() => {
            // A second press before the new widget renders must not start a second attempt.
            if (phaseRef.current !== "failed") return
            show(CHECKING)
            setAttempt((current) => current + 1)
        }, [show])

        if (!siteKey) {
            return null
        }

        const progressText =
            view.phase === "retrying"
                ? t("auth.shared.securityCheckRetrying")
                : showProgress && view.phase === "checking"
                  ? t("auth.shared.securityCheckChecking")
                  : null

        return (
            <div className={className}>
                <div className="flex w-full max-w-md flex-col items-center gap-2">
                    <div ref={containerRef} />
                    {progressText ? (
                        <p className={cn(STATUS_TEXT_CLASS, "justify-center")} role="status">
                            {progressText}
                        </p>
                    ) : null}
                    {view.phase === "failed" ? (
                        <>
                            <div className={cn(ERROR_TEXT_CLASS, "text-center")} role="alert">
                                <span>{t(FAILURE_TEXT_KEY[view.failure.kind])}</span>
                                {view.failure.code ? (
                                    <div className="text-muted-foreground">
                                        {t("auth.shared.securityCheckErrorCode", {
                                            code: view.failure.code,
                                        })}
                                    </div>
                                ) : null}
                            </div>
                            <Button type="button" variant="outline" size="sm" onClick={retry}>
                                {t("auth.shared.securityCheckTryAgain")}
                            </Button>
                            {failureAction}
                        </>
                    ) : null}
                </div>
            </div>
        )
    },
)

TurnstileWidget.displayName = "TurnstileWidget"

export {TurnstileWidget}
