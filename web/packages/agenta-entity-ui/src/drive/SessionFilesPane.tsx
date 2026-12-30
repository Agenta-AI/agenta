/**
 * SessionFilesPane: the Files tab of the right pane. This conversation's open, quick-look and staged
 * atoms go to the shared {@link DriveExplorer}. The pane around it closes and widens it.
 *
 * Every opener (tiles, in-thread cards, rail rows, chat links, the config pane's Files section,
 * the agent overview) sets the same per-session atoms; `useSessionFilesPane` folds them into the
 * split's open flag.
 */
import {useCallback, useEffect, useMemo, useRef} from "react"

import {clearQuoteReveal, getQuotes, useQuoteReveal} from "@agenta/editor/quote-selection"
import {type DriveId} from "@agenta/entities/drive"
import {useSessionDriveSummary} from "@agenta/entities/drive"
import {createT} from "@agenta/i18n"
import filesPaneCatalog from "@agenta/i18n/catalogs/entityUi.filesPane"
import {playgroundInspectorEnabledAtom} from "@agenta/shared/state"
import {atom, useAtom, useAtomValue} from "jotai"
import {atomFamily} from "jotai-family"

import type {DriveLinkItem} from "./DriveExplorer"
import {useDriveArtifactId, useDriveRevisionId} from "./driveSessionContext"
import {LazyDriveExplorer} from "./lazyDriveExplorer"
import {driveQuickLookAtomFamily} from "./quickLook"
import {filesDrawerStagedAtomFamily, resolveQuickLookPath} from "./SessionFilesDrawer"
import {useDriveGeneration} from "./useDriveGeneration"

// The pane's open flag belongs to the chat PANEL (keyed by the app scope), not to one session:
// adding or switching tabs must not snap an open pane shut. Quick-look + staged drops stay
// per-session (they are selection state) and latch this flag open via the effect below.
export const sessionFilesPaneOpenAtomFamily = atomFamily((_scope: string) => atom(false))

// This hook mounts more than once per session; each reveal opens the file once.
const openedReveals = new Map<string, number>()

// The id labels are built in a memo; they read the language when it runs.
const tNow = createT(filesPaneCatalog)

/** The pane's open/close/toggle — one hook so the splitter host, the session bar toggle, and
 * every opener (config Files section, context rail, inspector) drive the SAME state. */
/** `scope` is the HOST's to resolve (the desktop passes its chat scope key) — the package must
 * not reach into the app's chat slice for it. */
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
    const [quickLook] = useAtom(driveQuickLookAtomFamily(sessionId))
    const [staged, setStaged] = useAtom(filesDrawerStagedAtomFamily(sessionId))
    const artifactId = useDriveArtifactId()
    const revisionId = useDriveRevisionId()

    // Summary drive (cheap) — DriveExplorer lazy-loads the rest. Gated on open (the agent-mount query
    // keys on artifactId, so a live id while collapsed would fetch the agent drive before it's shown).
    const drive = useSessionDriveSummary(
        open ? sessionId : "",
        open ? (artifactId ?? undefined) : undefined,
        open ? (revisionId ?? undefined) : undefined,
    )

    // Every opener writes a fresh request, so the same path clicked twice still re-opens.
    const requestSeq = useRef(0)
    const initialPathSeq = useMemo(() => (requestSeq.current += 1), [quickLook])
    // A quick look resolves a tail to the presented path; an empty path is the root itself.
    const initialPath = useMemo(
        () =>
            quickLook
                ? quickLook.path && !quickLook.exact
                    ? resolveQuickLookPath(
                          drive.recents,
                          quickLook.path,
                          drive.driveEntries,
                          drive.homeSlug,
                          drive.homeAtRoot,
                      )
                    : quickLook.path
                : null,
        [quickLook, drive.recents, drive.driveEntries, drive.homeSlug, drive.homeAtRoot],
    )

    // Raw ids are a DEBUGGING affordance (wiring an SDK call, filing a bug), so they ride the same
    // switch as the rest of the inspection surface — off, the overflow menu is just "Download all".
    const inspectorEnabled = useAtomValue(playgroundInspectorEnabledAtom)
    const driveIds = useMemo(
        () =>
            !inspectorEnabled
                ? []
                : ([
                      drive.mount?.id
                          ? {
                                key: "mount",
                                label: tNow("entityUi.filesPane.driveId"),
                                value: drive.mount.id,
                            }
                          : null,
                      sessionId
                          ? {
                                key: "owner",
                                label: tNow("entityUi.filesPane.sessionId"),
                                value: sessionId,
                            }
                          : null,
                  ].filter(Boolean) as DriveId[]),
        [inspectorEnabled, drive.mount?.id, sessionId],
    )

    const driveGeneration = useDriveGeneration(drive.mount?.id)

    return (
        <LazyDriveExplorer
            key={driveGeneration}
            drive={drive}
            initialPath={initialPath}
            initialPathSeq={initialPathSeq}
            folderHint={quickLook?.folder ? initialPath : null}
            onSelectionChange={onSelectionChange}
            parent={parent}
            driveIds={driveIds}
            stagedFiles={staged}
            onStagedChange={setStaged}
            readOnly={readOnly}
        />
    )
}
