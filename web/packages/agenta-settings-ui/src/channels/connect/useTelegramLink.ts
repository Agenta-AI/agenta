import {useCallback, useEffect, useRef, useState} from "react"

import type {ChannelsActions, HostedTelegramLink} from "../types"

/** "idle" until the person asks: getting the link creates a pending connection on the server. */
export type TelegramLinkStep =
    | "idle"
    | "preparing"
    | "qr"
    | "waiting"
    | "linked"
    | "expired"
    | "unavailable"

export interface TelegramLinkState {
    step: TelegramLinkStep
    link: HostedTelegramLink | null
    /** Fixed when the link is made: going back to the code does not extend it. */
    expiresAt: number
    minting: boolean
    mint: () => Promise<void>
    /** Telegram opened from here. */
    wait: () => void
    /** The person says the chat is linked: checks now, not at the next poll. */
    check: () => Promise<void>
    checking: boolean
}

/** The hosted bot: makes the one-time link, then polls for the /start that binds the chat. */
export const useTelegramLink = ({
    actions,
    enabled,
    pollIntervalMs,
    onLinked,
    onUnconfirmed,
}: {
    actions: ChannelsActions
    enabled: boolean
    pollIntervalMs: number
    onLinked: () => Promise<void> | void
    /** The person says it is linked, but no bind shows yet. */
    onUnconfirmed: () => Promise<void> | void
}): TelegramLinkState => {
    const [step, setStep] = useState<TelegramLinkStep>("idle")
    const [link, setLink] = useState<HostedTelegramLink | null>(null)
    const [expiresAt, setExpiresAt] = useState(0)
    const [minting, setMinting] = useState(false)
    const [checking, setChecking] = useState(false)
    const baseline = useRef(0)
    const busy = useRef(false)
    const done = useRef(false)
    const alive = useRef(true)
    // The poll calls the latest callback without starting again on every render.
    const latest = useRef({onLinked, onUnconfirmed})
    latest.current = {onLinked, onUnconfirmed}
    useEffect(() => {
        alive.current = true
        return () => {
            alive.current = false
        }
    }, [])

    const mint = async () => {
        if (busy.current) return
        busy.current = true
        done.current = false
        setMinting(true)
        // The line that says why there is no link stays while its Retry runs.
        setStep((current) => (current === "unavailable" ? current : "preparing"))
        try {
            const next = await actions.connectHostedTelegram()
            const count = await actions
                .countHostedTelegramBindings(next.connectionId)
                .catch(() => 0)
            if (!alive.current) return
            baseline.current = count
            setLink(next)
            setExpiresAt(Date.now() + next.expiresInSeconds * 1000)
            setStep("qr")
        } catch {
            if (!alive.current) return
            setLink(null)
            setStep("unavailable")
        } finally {
            busy.current = false
            if (alive.current) setMinting(false)
        }
    }

    const isBound = useCallback(
        async (connectionId: string) => {
            const count = await actions.countHostedTelegramBindings(connectionId).catch(() => 0)
            return count > baseline.current
        },
        [actions],
    )
    // Both the poll and the person can find the bind; the first one ends the flow.
    const finish = useCallback(async () => {
        if (done.current) return
        done.current = true
        try {
            await latest.current.onLinked()
            if (alive.current) setStep("linked")
        } catch {
            // The reload failed: the next poll tries again.
            done.current = false
        }
    }, [])

    // A scan from a phone never presses the button, so the poll starts with the code.
    const polling = enabled && !!link && (step === "qr" || step === "waiting")
    useEffect(() => {
        if (!polling || !link) return
        let cancelled = false
        let timer: ReturnType<typeof setTimeout> | undefined
        const tick = async () => {
            const bound = await isBound(link.connectionId)
            if (cancelled) return
            if (bound) await finish()
            if (cancelled || done.current) return
            if (Date.now() > expiresAt) setStep("expired")
            else timer = setTimeout(() => void tick(), pollIntervalMs)
        }
        timer = setTimeout(() => void tick(), pollIntervalMs)
        return () => {
            cancelled = true
            clearTimeout(timer)
        }
    }, [polling, link, expiresAt, isBound, finish, pollIntervalMs])

    const check = async () => {
        if (!link || checking) return
        setChecking(true)
        try {
            if (await isBound(link.connectionId)) await finish()
            else if (alive.current) await latest.current.onUnconfirmed()
        } catch {
            // The poll still runs and finds the bind.
        } finally {
            if (alive.current) setChecking(false)
        }
    }

    return {
        step,
        link,
        expiresAt,
        minting,
        mint,
        wait: () => setStep("waiting"),
        check,
        checking,
    }
}
