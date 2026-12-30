/** The Files tab of the right pane, and the open state every opener shares. */
import {useCallback, useEffect} from "react"

import {clearQuoteReveal, getQuotes, useQuoteReveal} from "@agenta/editor/quote-selection"
import {atom, useAtom} from "jotai"
import {atomFamily} from "jotai-family"

import type {DriveLinkItem} from "./DriveExplorer"
import {LazyDriveExplorer} from "./lazyDriveExplorer"
import {driveQuickLookAtomFamily} from "./quickLook"
import {useDriveGeneration} from "./useDriveGeneration"
import {filesDrawerStagedAtomFamily, useSessionDriveRequest} from "./useSessionDriveRequest"

// By app scope, not by session: a switch of chats does not close the pane.
export const sessionFilesPaneOpenAtomFamily = atomFamily((_scope: string) => atom(false))

// This hook mounts more than once per session; each reveal opens the file once.
const openedReveals = new Map<string, number>()

/** The pane's open state for every opener. `scope` is the host's own key. */
export const useSessionFilesPane = (scope: string, sessionId: string) => {
    const [scopeOpen, setScopeOpen] = useAtom(sessionFilesPaneOpenAtomFamily(scope))
    const [quickLook, setQuickLook] = useAtom(driveQuickLookAtomFamily(sessionId))
    const [staged, setStaged] = useAtom(filesDrawerStagedAtomFamily(sessionId))
    // A per-session opener (file card, chat link, staged drop) latches the panel-level flag, so
    // the pane it opened survives a later session switch/add.
    const sessionRequested = quickLook != null || staged.length > 0
    useEffect(() => {
        if (sessionRequested) setScopeOpen(true)
    }, [sessionRequested, setScopeOpen])
    const open = scopeOpen || sessionRequested
    // A composer chip asked to show its comment: open its file; the comment layer opens the pin.
    const reveal = useQuoteReveal(sessionId)
    useEffect(() => {
        if (!reveal || openedReveals.get(sessionId) === reveal.seq) return
        openedReveals.set(sessionId, reveal.seq)
        const quote = getQuotes(sessionId).find((held) => held.id === reveal.id)
        if (quote?.source.kind === "preview")
            setQuickLook({path: quote.source.displayPath, exact: true})
        else clearQuoteReveal(sessionId, reveal.seq)
    }, [reveal, sessionId, setQuickLook])
    const close = useCallback(() => {
        setScopeOpen(false)
        setQuickLook(null)
        setStaged([])
    }, [setScopeOpen, setQuickLook, setStaged])
    const openPane = useCallback(() => setScopeOpen(true), [setScopeOpen])
    const toggle = useCallback(() => (open ? close() : openPane()), [open, close, openPane])
    return {open, close, openPane, toggle}
}

export function SessionFilesPane({
    scope,
    sessionId,
    onSelectionChange,
    parent,
    readOnly = false,
}: {
    scope: string
    sessionId: string
    /** Every selection, for a host that mirrors it in the URL. */
    onSelectionChange?: (item: DriveLinkItem) => void
    /** The way out above the root (a phone's Back to the session). */
    parent?: {label: string; onOpen: () => void}
    readOnly?: boolean
}) {
    const {open} = useSessionFilesPane(scope, sessionId)
    const request = useSessionDriveRequest(sessionId, open)
    const driveGeneration = useDriveGeneration(request.drive.mount?.id)

    return (
        <LazyDriveExplorer
            key={driveGeneration}
            {...request}
            onSelectionChange={onSelectionChange}
            parent={parent}
            readOnly={readOnly}
        />
    )
}
