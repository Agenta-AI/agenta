import {useEffect, useRef, useState, type FormEvent} from "react"

import {clearEmailCodeAttempt, resendEmailCode, submitEmailCodeDetailed} from "@agenta/auth"
import {useT} from "@agenta/i18n"
import otpVerifyCatalog from "@agenta/i18n/catalogs/auth.otpVerify"
import {Button, Spinner} from "@agenta/ui/ui"
import {
    ArrowClockwise,
    ArrowLeft,
    ArrowSquareOut,
    CheckCircle,
    PaperPlaneTilt,
    Tray,
} from "@phosphor-icons/react"

import {STATUS_TEXT_CLASS} from "./classes"
import {OtpInput, type OtpInputHandle} from "./OtpInput"
import {ShowErrorMessage} from "./ShowErrorMessage"
import type {AuthMessage, AuthSuccessPayload} from "./types"
import {useAuthFailureText} from "./useAuthFailureText"
import {useShake} from "./useShake"

const CODE_LENGTH = 6
const RESEND_COOLDOWN_S = 60

/** Webmail inboxes we can open straight to, by the address's domain. */
const GMAIL: [string, string] = [
    "Gmail",
    "https://mail.google.com/mail/u/0/#search/from%3Aagenta+newer_than%3A1h",
]
const OUTLOOK: [string, string] = ["Outlook", "https://outlook.live.com/mail/0/"]
const ICLOUD: [string, string] = ["iCloud Mail", "https://www.icloud.com/mail"]
const PROTON: [string, string] = ["Proton Mail", "https://mail.proton.me/"]
const INBOXES: Record<string, [string, string]> = {
    "gmail.com": GMAIL,
    "googlemail.com": GMAIL,
    "outlook.com": OUTLOOK,
    "hotmail.com": OUTLOOK,
    "live.com": OUTLOOK,
    "yahoo.com": ["Yahoo Mail", "https://mail.yahoo.com/"],
    "icloud.com": ICLOUD,
    "me.com": ICLOUD,
    "proton.me": PROTON,
    "protonmail.com": PROTON,
}

export interface OtpVerifyFormProps {
    email: string
    message: Partial<AuthMessage>
    setMessage: (message: AuthMessage) => void
    /** Session cookie is set; the app navigates / hydrates from here. */
    onSuccess: (payload: AuthSuccessPayload) => Promise<void>
    /** Restart the flow (bad state, or "use a different email"). Attempt info is cleared first. */
    onRestart: () => void
    onAuthError?: (error: unknown) => void
    /** Fires as the verify call starts / definitively fails — the app's auth-flow gate. */
    onSubmitStart?: () => void
    onFail?: () => void
}

/** The code step of the OTP flow: six cells that verify on the last one, a resend countdown. */
export const OtpVerifyForm = ({
    email,
    message,
    setMessage,
    onSuccess,
    onRestart,
    onAuthError,
    onSubmitStart,
    onFail,
}: OtpVerifyFormProps) => {
    const t = useT(otpVerifyCatalog)
    const failureText = useAuthFailureText()
    const [code, setCode] = useState("")
    const [status, setStatus] = useState<"idle" | "verifying" | "verified">("idle")
    const [resendIn, setResendIn] = useState(RESEND_COOLDOWN_S)
    const inputRef = useRef<OtpInputHandle>(null)
    const [shakeClass, shake] = useShake()
    const inbox = INBOXES[email.split("@")[1]?.trim().toLowerCase() ?? ""]

    // Returning to the tab means returning with the code — put the caret where it goes.
    useEffect(() => {
        const handleFocus = () => inputRef.current?.focus()
        window.addEventListener("focus", handleFocus)
        return () => window.removeEventListener("focus", handleFocus)
    }, [])

    useEffect(() => {
        if (resendIn <= 0) return
        const timer = setTimeout(() => setResendIn((seconds) => seconds - 1), 1000)
        return () => clearTimeout(timer)
    }, [resendIn])

    const restart = async () => {
        await clearEmailCodeAttempt()
        onRestart()
    }

    const verify = async (value: string) => {
        if (status !== "idle") return
        try {
            setStatus("verifying")
            onSubmitStart?.()
            const outcome = await submitEmailCodeDetailed(value)
            if (outcome.kind === "ok") {
                await clearEmailCodeAttempt()
                setStatus("verified")
                await onSuccess({
                    user: outcome.user,
                    createdNewRecipeUser: outcome.createdNewRecipeUser,
                })
                return
            }
            setStatus("idle")
            if (outcome.kind === "failed") {
                // The code was never checked, so keep it for a retry and do not shake.
                setMessage({message: failureText(outcome.failure), type: "error"})
                onFail?.()
                inputRef.current?.focus()
                return
            }
            if (outcome.kind === "not-allowed") {
                // Keep the message on screen: a restart would clear it.
                setCode("")
                setMessage({message: outcome.message, type: "error"})
                onFail?.()
                await clearEmailCodeAttempt()
                return
            }
            setCode("")
            shake()
            inputRef.current?.focus()
            if (outcome.kind === "incorrect") {
                const left = outcome.attemptsLeft
                setMessage({
                    message: t("auth.otpVerify.incorrectCode", {count: left}),
                    type: "error",
                })
            } else if (outcome.kind === "expired") {
                setMessage({
                    message: t("auth.otpVerify.codeExpired"),
                    type: "error",
                })
                setResendIn(0)
            } else {
                setMessage({message: t("auth.otpVerify.authenticationFailed"), type: "error"})
                onFail?.()
                await restart()
            }
        } catch (error) {
            setStatus("idle")
            onAuthError?.(error)
            onFail?.()
        }
    }

    const handleCode = (value: string) => {
        if (status !== "idle") return
        setCode(value)
        if (message.type === "error") setMessage({} as AuthMessage)
        if (value.length === CODE_LENGTH) void verify(value)
    }

    const submit = (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault()
        if (code.length < CODE_LENGTH) {
            setMessage({message: t("auth.otpVerify.enterAllCharacters"), type: "error"})
            shake()
            return
        }
        void verify(code)
    }

    const resend = async () => {
        const outcome = await resendEmailCode()
        if (outcome.kind === "ok") {
            setMessage({message: t("auth.otpVerify.newCodeSent"), type: "info"})
            setCode("")
            setResendIn(RESEND_COOLDOWN_S)
            inputRef.current?.focus()
        } else if (outcome.kind === "failed") {
            setMessage({message: outcome.message, type: "error"})
        } else {
            setMessage({message: t("auth.otpVerify.couldNotSendNewCode"), type: "error"})
            await restart()
        }
    }

    return (
        <div className="flex w-full flex-col gap-6">
            <form className="flex w-full flex-col gap-2" onSubmit={submit} noValidate>
                <div className={shakeClass}>
                    <OtpInput
                        ref={inputRef}
                        value={code}
                        onChange={handleCode}
                        length={CODE_LENGTH}
                        error={message.type === "error"}
                        status={status === "idle" ? undefined : status}
                        autoFocus
                        disabled={status === "verified"}
                    />
                </div>
                {status === "verifying" ? (
                    <p className={STATUS_TEXT_CLASS}>
                        <Spinner aria-hidden size="small" />
                        {t("auth.otpVerify.verifying")}
                    </p>
                ) : status === "verified" ? (
                    <p className={`${STATUS_TEXT_CLASS} text-success`}>
                        <CheckCircle size={15} />
                        {t("auth.otpVerify.codeVerified")}
                    </p>
                ) : message.type === "error" ? (
                    <ShowErrorMessage info={message} />
                ) : message.message ? (
                    <p className={STATUS_TEXT_CLASS}>
                        <PaperPlaneTilt size={14} />
                        {message.message}
                    </p>
                ) : null}
            </form>

            <div className="flex items-center justify-between gap-2 border-0 border-t border-solid border-border-muted pt-3.5">
                <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="-ml-2 text-label text-muted-foreground hover:text-foreground"
                    onClick={restart}
                >
                    <ArrowLeft size={14} />
                    {t("auth.otpVerify.useDifferentEmail")}
                </Button>
                <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    className="rounded-md text-label tabular-nums"
                    disabled={resendIn > 0 || status !== "idle"}
                    onClick={resend}
                >
                    <ArrowClockwise size={12} />
                    {resendIn > 0
                        ? t("auth.otpVerify.resendCodeIn", {
                              time: `${Math.floor(resendIn / 60)}:${String(resendIn % 60).padStart(2, "0")}`,
                          })
                        : t("auth.otpVerify.resendCode")}
                </Button>
            </div>

            {inbox ? (
                <a
                    href={inbox[1]}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="auth-rise flex items-start gap-3 rounded-lg border border-solid border-border-muted bg-muted px-4 py-3.5 leading-5 text-foreground no-underline outline-none transition-colors hover:border-ring focus-visible:border-ring focus-ring"
                >
                    <Tray size={18} className="mt-px flex-none text-muted-foreground" />
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <span className="text-label">
                            {t("auth.otpVerify.openInbox", {inbox: inbox[0]})}
                        </span>
                        <span className="truncate text-label text-muted-foreground">
                            {t("auth.otpVerify.sentTo", {email})}
                        </span>
                    </span>
                    <ArrowSquareOut size={15} className="mt-0.5 flex-none text-muted-foreground" />
                </a>
            ) : null}
        </div>
    )
}
