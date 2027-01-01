/** Asks the person when an app's file call needs more access than it has, and stores the answer. */
import {useCallback, useRef, useState} from "react"

import type {AppAccess, GrantLevel, GrantRecord} from "@agenta/entities/drive"

import type {AccessQuestionProps} from "./AppAccessDialogs"
import {effectiveAccess, type GrantStore} from "./htmlAppEnv"

type Need = AccessQuestionProps["need"]

const EMPTY_GRANT: GrantRecord = {level: null, writeRefused: false}

/** What to ask for a call that needs `need`; null when the stored answer settles it. */
const questionFor = ({
    record,
    need,
    declared,
    canEditMounts,
}: {
    record: GrantRecord
    need: GrantLevel
    declared: GrantLevel | undefined
    canEditMounts: boolean
}): Need | null => {
    // The manifest declares write: the first call asks for both at once.
    if (record.level === null && declared === "read-write" && canEditMounts) return "change"
    if (need === "read") return record.level === null ? "read" : null
    if (record.level === "none" || record.level === "read-write") return null
    // Only undeclared apps ask on a write; not where edits are off or refused.
    return declared || !canEditMounts || record.writeRefused ? null : "change"
}

/** What an answer leaves in the store. */
const answered = (
    question: Need,
    answer: AppAccess,
    latest: GrantRecord,
    declared: GrantLevel | undefined,
): GrantRecord => {
    if (question === "read") return {...latest, level: answer}
    if (answer !== "none") return {level: answer, writeRefused: answer !== "read-write"}
    // Don't allow on an upgrade keeps the read the app has; reading stays its own question.
    const kept = latest.level ?? (declared === "read-write" ? "none" : null)
    return {level: kept, writeRefused: true}
}

export function useAccessQuestion({
    mountId,
    dir,
    grants,
    canEditMounts,
    declared,
}: {
    mountId: string | null
    dir: string
    grants: GrantStore
    canEditMounts: boolean
    /** The access the manifest declares. */
    declared: GrantLevel | undefined
}) {
    const appKey = `${mountId ?? ""}/${dir}`
    const [question, setQuestion] = useState<{
        id: number
        appKey: string
        need: Need
        open: boolean
    } | null>(null)
    /** The app whose write was refused because it may only read. */
    const [writeFailedIn, setWriteFailedIn] = useState<string | null>(null)
    const answerRef = useRef<((answer: AppAccess | null) => void) | null>(null)

    const settle = useCallback((next: AppAccess | null) => {
        setQuestion((current) => current && {...current, open: false})
        answerRef.current?.(next)
        answerRef.current = null
    }, [])
    /** The app went away: nothing is stored. */
    const cancel = useCallback(() => settle(null), [settle])

    const requestAccess = useCallback(
        async (need: GrantLevel): Promise<AppAccess> => {
            if (!mountId) return "none"
            const record = grants.get(mountId, dir) ?? EMPTY_GRANT
            const asks = questionFor({record, need, declared, canEditMounts})
            let level = record.level
            if (asks) {
                const answer = await new Promise<AppAccess | null>((resolve) => {
                    // One question at a time: a newer one cancels the open one.
                    answerRef.current?.(null)
                    answerRef.current = resolve
                    setQuestion((last) => ({
                        id: (last?.id ?? 0) + 1,
                        appKey,
                        need: asks,
                        open: true,
                    }))
                })
                const latest = grants.get(mountId, dir) ?? EMPTY_GRANT
                level = latest.level
                // A level stored while the question was open (another view of this app) wins.
                if (answer !== null && latest.level === record.level) {
                    const next = answered(asks, answer, latest, declared)
                    grants.set(mountId, dir, next)
                    level = next.level
                }
            }
            const access = effectiveAccess(level, canEditMounts)
            if (need === "read-write" && access === "read") setWriteFailedIn(appKey)
            return access
        },
        [mountId, dir, appKey, grants, canEditMounts, declared],
    )

    return {
        question: question?.appKey === appKey ? question : null,
        needsWrite: declared === "read-write" || writeFailedIn === appKey,
        requestAccess,
        answer: settle,
        cancel,
    }
}
