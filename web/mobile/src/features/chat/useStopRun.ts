import {useCallback, useEffect, useRef, useState} from "react"

import {latestTurnId, resolveStopExecution} from "@agenta/chat/assets"
import {isSessionTurnStopping} from "@agenta/chat/model"
import {getSessionTurnId} from "@agenta/chat/state"
import {cancelSessionExecution} from "@agenta/entities/session"
import type {UIMessage} from "ai"

import {cancelledStopAction} from "./stopHereState"

/** The server did not answer, or the run it named was over and a newer one works now. */
export type StopFailure = "unanswered" | "newer_run"

/** Stops the run on the server first, then here; holds "stopping" until the server or the run ends it. */
export const useStopRun = ({
    sessionId,
    projectId,
    messages,
    sessionTurnId,
    stoppingTurnId,
    stopStateLoading,
    hitlPending,
    streamingHere,
    working,
    stop,
    voidPendingResume,
}: {
    sessionId: string
    projectId: string
    messages: UIMessage[]
    sessionTurnId?: string | null
    stoppingTurnId?: string | null
    /** The first liveness read has not answered. */
    stopStateLoading: boolean
    hitlPending: boolean
    /** This client streams the run. */
    streamingHere: boolean
    /** The run goes on, here or elsewhere. */
    working: boolean
    /** Ends the local stream. */
    stop: () => void
    voidPendingResume: () => void
}) => {
    const streamingHereRef = useRef(streamingHere)
    streamingHereRef.current = streamingHere
    const hitlPendingRef = useRef(hitlPending)
    hitlPendingRef.current = hitlPending
    const [stoppingHere, setStoppingHere] = useState(false)
    const [failure, setFailure] = useState<StopFailure | null>(null)
    const stopWatchdogTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const awaitingServerStopRef = useRef(false)
    const expectedStopExecutionIdRef = useRef<string | undefined>(undefined)
    const retryStopRef = useRef(false)
    const stopSessionIdRef = useRef(sessionId)
    stopSessionIdRef.current = sessionId
    const serverStopping = isSessionTurnStopping({
        currentTurnId: sessionTurnId ?? latestTurnId(messages),
        stoppingTurnId,
    })
    const stopping = stoppingHere || serverStopping || (stopStateLoading && hitlPending)
    const settleParkedStop = useCallback(() => {
        if (stopWatchdogTimerRef.current) clearTimeout(stopWatchdogTimerRef.current)
        stopWatchdogTimerRef.current = null
        retryStopRef.current = false
        expectedStopExecutionIdRef.current = undefined
        // Server acceptance makes the local stop a render-only latch.
        stop()
        setStoppingHere(false)
    }, [stop])

    useEffect(() => {
        if (stopWatchdogTimerRef.current) clearTimeout(stopWatchdogTimerRef.current)
        stopWatchdogTimerRef.current = null
        retryStopRef.current = false
        expectedStopExecutionIdRef.current = undefined
        setStoppingHere(false)
    }, [sessionId])

    // The run ended: a stop that failed has nothing left to say.
    if (failure && !working) setFailure(null)
    useEffect(() => {
        if (streamingHere || !stopWatchdogTimerRef.current) return
        // A stop of a run not streamed here holds until the server marks it or the run ends.
        if (awaitingServerStopRef.current && !serverStopping && working) return
        awaitingServerStopRef.current = false
        clearTimeout(stopWatchdogTimerRef.current)
        stopWatchdogTimerRef.current = null
        retryStopRef.current = false
        expectedStopExecutionIdRef.current = undefined
        setStoppingHere(false)
    }, [streamingHere, serverStopping, working])
    useEffect(
        () => () => {
            if (stopWatchdogTimerRef.current) clearTimeout(stopWatchdogTimerRef.current)
        },
        [],
    )
    const stopResolutionRef = useRef<AbortController | null>(null)
    useEffect(
        () => () => {
            stopResolutionRef.current?.abort()
        },
        [sessionId],
    )

    // Composer Stop cancels on the server before changing local presentation.
    const stopHere = useCallback(() => {
        if (stopping) return
        // Fence a delayed approval release even when cancellation cannot be requested yet.
        voidPendingResume()
        if (!projectId || !sessionId) return
        setFailure(null)
        setStoppingHere(true)
        const wasParked = !streamingHereRef.current && hitlPending
        const isRetry = retryStopRef.current
        const expectedExecutionId = isRetry
            ? expectedStopExecutionIdRef.current
            : getSessionTurnId(sessionId)
        retryStopRef.current = false
        let resolutionController: AbortController | null = null
        const cancel = async () => {
            let resolvedExecutionId = expectedExecutionId
            if (!isRetry && !resolvedExecutionId && streamingHereRef.current) {
                const controller = new AbortController()
                resolutionController = controller
                stopResolutionRef.current?.abort()
                stopResolutionRef.current = controller
                const resolution = await resolveStopExecution({
                    readExecutionId: () => getSessionTurnId(sessionId),
                    isRunActive: () => streamingHereRef.current,
                    signal: controller.signal,
                })
                if (stopResolutionRef.current === controller) stopResolutionRef.current = null
                if (resolution.status !== "resolved") return {resolution} as const
                resolvedExecutionId = resolution.executionId
            }
            expectedStopExecutionIdRef.current = resolvedExecutionId
            const outcome = await cancelSessionExecution({
                sessionId,
                projectId,
                expectedExecutionId: resolvedExecutionId,
            })
            return {outcome} as const
        }
        void cancel()
            .then((result) => {
                if ("resolution" in result && result.resolution) {
                    if (result.resolution.status === "settled") {
                        setStoppingHere(false)
                    } else if (result.resolution.status === "timed_out") {
                        setStoppingHere(false)
                        setFailure("unanswered")
                    }
                    return
                }
                const {outcome} = result
                if (stopSessionIdRef.current !== sessionId) return
                if (outcome?.accepted) {
                    const action = cancelledStopAction({
                        parkedAtRequest: wasParked,
                        parkedAtResponse: !streamingHereRef.current && hitlPendingRef.current,
                        streaming: streamingHereRef.current,
                        retry: isRetry,
                        executionState: outcome.execution.state,
                    })
                    if (action === "settle-parked") {
                        settleParkedStop()
                        return
                    }
                    if (action === "settle-idle") {
                        setStoppingHere(false)
                        expectedStopExecutionIdRef.current = undefined
                        return
                    }
                    if (action === "abort-settled" || action === "abort-retry") {
                        stop()
                        setStoppingHere(false)
                        expectedStopExecutionIdRef.current = undefined
                        return
                    }
                    awaitingServerStopRef.current = action === "await-server"
                    stopWatchdogTimerRef.current = setTimeout(() => {
                        retryStopRef.current = true
                        stopWatchdogTimerRef.current = null
                        awaitingServerStopRef.current = false
                        setStoppingHere(false)
                    }, 30_000)
                    return
                }
                setStoppingHere(false)
                if (outcome && !outcome.conflict && outcome.execution.state === "idle") {
                    retryStopRef.current = false
                    expectedStopExecutionIdRef.current = undefined
                    return
                }
                if (outcome?.conflict) {
                    retryStopRef.current = false
                    expectedStopExecutionIdRef.current = undefined
                } else if (isRetry) {
                    retryStopRef.current = true
                }
                setFailure(outcome?.conflict ? "newer_run" : "unanswered")
            })
            .catch(() => {
                if (stopResolutionRef.current === resolutionController) {
                    stopResolutionRef.current = null
                }
                if (stopSessionIdRef.current !== sessionId) return
                if (isRetry) retryStopRef.current = true
                setStoppingHere(false)
                setFailure("unanswered")
            })
    }, [projectId, sessionId, stop, stopping, hitlPending, settleParkedStop, voidPendingResume])

    const clearStop = useCallback(() => {
        setStoppingHere(false)
        setFailure(null)
    }, [])
    return {stopping, stopFailure: failure, stopHere, clearStop}
}
