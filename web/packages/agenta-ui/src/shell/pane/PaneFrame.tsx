import {
    useCallback,
    useContext,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    type CSSProperties,
    type KeyboardEvent,
    type ReactNode,
    type RefObject,
} from "react"

import {useT} from "@agenta/i18n"
import paneCatalog from "@agenta/i18n/catalogs/ui.pane"

import {cn} from "../../foundation/utils/cn"
import {DialogScope} from "../../primitives/dialog-scope"
import {ResizeEdgeLine} from "../../primitives/resize-edge"

import {isFreeEscape} from "./escape"
import {PaneLayoutProvider} from "./layoutContext"
import {PageFocusContext, type ClaimPageFocus} from "./pageFocus"
import {
    isNarrowPane,
    PANE_CLOSE_MS,
    PANE_MIN_WIDTH,
    PANE_OPEN_MS,
    paneLayoutOf,
    paneMaxWidth,
} from "./paneMode"
import {PaneSaveToast} from "./PaneSaveIndicator"
import {PaneToastContext, usePaneToastPlace} from "./PaneToaster"
import type {PaneKind, PaneSaveStatus} from "./types"
import {usePaneResize} from "./usePaneResize"

type Phase = "opening" | "open" | "closing" | "closed"

export interface PaneFrameProps {
    open: boolean
    kind: PaneKind
    /** The stored width. The frame clamps what it draws. */
    width: number
    /** On release of a drag, or on each key step. Never while a drag runs. */
    onWidthCommit: (width: number) => void
    /** The least width of the page while the pane is docked. */
    pageMinWidth: number
    /** The page's own header. It stays in reach beside a docked and a floating pane. */
    pageHeader?: ReactNode
    /** A floating pane starts under this class ("top-12"), below the page's header. */
    floatTopClass?: string
    label: string
    /** Escape at the root, or a click on the scrim. The host asks its leave guard. */
    onClose: () => void
    /** Default true. False: Escape at the root leaves a docked pane open. A floating one closes. */
    escapeClosesDocked?: boolean
    /** Default true. False for a pane that opens with its page. */
    focusOnOpen?: boolean
    /** The pane, for a host that moves the focus into it (a header icon that swaps its content). */
    paneRef?: RefObject<HTMLElement | null>
    /** Element ids that take the focus back, in order, when the opener is not in the page body. */
    returnFocusIds?: readonly string[]
    /** The saves of what the pane holds: a failed one shows its toast in every view, also with no bar. */
    saveStatus?: PaneSaveStatus
    page: ReactNode
    /** It stays mounted while the pane is closed. */
    children: ReactNode
}

/** The page and the pane beside, over, or in place of it: one tree in every layout. */
export function PaneFrame({
    open,
    kind,
    width,
    onWidthCommit,
    pageMinWidth,
    pageHeader,
    floatTopClass = "top-0",
    label,
    onClose,
    escapeClosesDocked = true,
    focusOnOpen = true,
    paneRef,
    returnFocusIds,
    saveStatus,
    page,
    children,
}: PaneFrameProps) {
    const t = useT(paneCatalog)
    const toasts = usePaneToastPlace()
    // The page's own, else the app's stack.
    const outside = useContext(PaneToastContext)
    const rowRef = useRef<HTMLDivElement>(null)
    const pageRef = useRef<HTMLDivElement>(null)
    const [pane, setPaneNode] = useState<HTMLElement | null>(null)
    // Stable, or React runs it again each render and the state change loops.
    const setPane = useCallback(
        (node: HTMLElement | null) => {
            setPaneNode(node)
            if (paneRef) paneRef.current = node
        },
        [paneRef],
    )

    const [rowWidth, setRowWidth] = useState(0)
    useLayoutEffect(() => {
        const row = rowRef.current
        if (!row) return
        setRowWidth(row.offsetWidth)
        if (typeof ResizeObserver === "undefined") return
        const observer = new ResizeObserver(() => setRowWidth(row.offsetWidth))
        observer.observe(row)
        return () => observer.disconnect()
    }, [])

    const max = paneMaxWidth(kind, rowWidth, pageMinWidth)
    const covers = kind === "page" || kind === "phone"
    const {shown, dragging, edgeProps} = usePaneResize({
        width,
        max,
        enabled: !covers,
        onCommit: onWidthCommit,
    })
    const narrow = isNarrowPane(paneLayoutOf(kind, shown))
    // One object per kind and size, so a drag does not render what reads the layout.
    const layout = useMemo(
        () => paneLayoutOf(kind, narrow ? PANE_MIN_WIDTH : Number.MAX_SAFE_INTEGER),
        [kind, narrow],
    )

    // Set during render: an effect would leave one frame without the pane, and a close would jump.
    const [phase, setPhase] = useState<Phase>(open ? "open" : "closed")
    const [wasOpen, setWasOpen] = useState(open)
    // Read before the commit, so a field in the pane that focuses itself is not taken for it.
    const [opener, setOpener] = useState<Element | null>(null)
    if (open !== wasOpen) {
        setWasOpen(open)
        if (open) setOpener(document.activeElement)
        setPhase(open ? "opening" : "closing")
    }
    useEffect(() => {
        if (phase !== "opening" && phase !== "closing") return
        const next = phase === "opening" ? "open" : "closed"
        const timer = window.setTimeout(
            () => setPhase(next),
            phase === "opening" ? PANE_OPEN_MS : PANE_CLOSE_MS,
        )
        return () => window.clearTimeout(timer)
    }, [phase])

    // Back from the full page it fades: the open motion would grow the width from zero.
    const [lastKind, setLastKind] = useState(kind)
    const [unfull, setUnfull] = useState(false)
    if (kind !== lastKind) {
        setLastKind(kind)
        setUnfull(lastKind === "page" && open)
    }
    useEffect(() => {
        if (!unfull) return
        const timer = window.setTimeout(() => setUnfull(false), PANE_CLOSE_MS)
        return () => window.clearTimeout(timer)
    }, [unfull])

    const bodyInert = open && kind !== "docked"

    const returnIdsRef = useRef(returnFocusIds)
    returnIdsRef.current = returnFocusIds
    const focusOnOpenRef = useRef(focusOnOpen)
    focusOnOpenRef.current = focusOnOpen
    const openerRef = useRef(opener)
    openerRef.current = opener
    // What in the page asked for the focus while the pane covered it.
    const claimRef = useRef<(() => void) | null>(null)
    const claimPageFocus = useCallback<ClaimPageFocus>((take) => {
        claimRef.current = take
        return () => {
            if (claimRef.current === take) claimRef.current = null
        }
    }, [])
    const openBefore = useRef(false)
    useEffect(() => {
        const before = openBefore.current
        openBefore.current = open
        if (before === open || !pane) return
        const claimed = claimRef.current
        claimRef.current = null
        const active = document.activeElement
        if (open) {
            // Something in the pane that took the focus itself keeps it.
            if (focusOnOpenRef.current && !pane.contains(active)) pane.focus({preventScroll: true})
            return
        }
        if (claimed) {
            const frame = requestAnimationFrame(claimed)
            return () => cancelAnimationFrame(frame)
        }
        // Focus that already moved on (another panel, a dialog) stays where it is.
        if (active && active !== document.body && !pane.contains(active)) return
        const from = openerRef.current
        const back = from instanceof HTMLElement && from.isConnected ? from : null
        const named = (returnIdsRef.current ?? [])
            .map((id) => document.getElementById(id))
            .find((element) => element !== null)
        const target = back && pageRef.current?.contains(back) ? back : (named ?? back)
        // One frame later: the page is inert until this commit is on screen.
        const frame = requestAnimationFrame(() => target?.focus({preventScroll: true}))
        return () => cancelAnimationFrame(frame)
    }, [open, pane])
    // A resize that lays the pane over the page takes the focus the page would strand.
    useLayoutEffect(() => {
        if (bodyInert && pane && pageRef.current?.contains(document.activeElement)) {
            pane.focus({preventScroll: true})
        }
    }, [bodyInert, pane])

    // The phone layout has no edge: the focus that was on it stays in the pane.
    const coveredBefore = useRef(covers)
    useLayoutEffect(() => {
        const before = coveredBefore.current
        coveredBefore.current = covers
        const active = document.activeElement
        if (covers && !before && open && (!active || active === document.body))
            pane?.focus({preventScroll: true})
    }, [covers, open, pane])
    const closeOnEscape = (event: KeyboardEvent<HTMLElement>) => {
        if (!isFreeEscape(event)) return
        event.preventDefault()
        onClose()
    }

    const moving = phase === "opening" || phase === "closing"
    const state = open ? "open" : "closed"
    return (
        // Clipped, not scrollable: focus in a row wider than a phone must not scroll it sideways.
        <div ref={rowRef} className="relative flex h-full min-h-0 min-w-0 overflow-x-clip">
            <div
                className="flex h-full min-h-0 min-w-0 flex-1 flex-col"
                inert={open && covers}
                // Over a scrim only the page's header is in reach, and the pane is what it closes.
                onKeyDown={open && kind === "floating" ? closeOnEscape : undefined}
            >
                {/* What the header does to the pane's item reports in the pane while that is open. */}
                <PaneToastContext.Provider value={open ? toasts : outside}>
                    {saveStatus ? <PaneSaveToast status={saveStatus} /> : null}
                    {pageHeader}
                </PaneToastContext.Provider>
                <div
                    ref={pageRef}
                    className={cn(
                        "isolate flex min-h-0 min-w-0 flex-1 flex-col",
                        // Covered, it keeps its layout and its scroll.
                        covers && phase === "open" && "invisible",
                    )}
                    inert={bodyInert}
                >
                    <PageFocusContext.Provider value={claimPageFocus}>
                        {page}
                    </PageFocusContext.Provider>
                </div>
            </div>
            {kind === "floating" && phase !== "closed" ? (
                <div
                    aria-hidden
                    data-testid="pane-scrim"
                    data-state={state}
                    className={cn(
                        "ag-pane-scrim absolute inset-x-0 bottom-0 z-20 bg-overlay",
                        floatTopClass,
                    )}
                    onClick={onClose}
                />
            ) : null}
            <aside
                ref={setPane}
                aria-label={label}
                tabIndex={-1}
                data-testid="pane-frame"
                data-mode={kind}
                data-state={state}
                data-moving={moving || undefined}
                data-unfull={unfull || undefined}
                onKeyDown={kind === "floating" || escapeClosesDocked ? closeOnEscape : undefined}
                style={
                    covers
                        ? undefined
                        : ({
                              width: shown,
                              maxWidth: "100%",
                              "--ag-pane-w": `${shown}px`,
                          } as CSSProperties)
                }
                className={cn(
                    "ag-pane min-h-0 shrink-0 outline-none",
                    phase === "closed" && "hidden",
                    kind === "docked" && "relative h-full",
                    kind === "floating" &&
                        cn("absolute bottom-0 right-0 z-20 shadow-overlay", floatTopClass),
                    covers && "absolute inset-0 z-30",
                    !covers && "border-0 border-l border-solid border-border-muted",
                )}
            >
                <div data-pane-content="" className="flex h-full min-h-0 w-full flex-col">
                    <PaneLayoutProvider layout={layout}>
                        {/* Dialogs opened in the pane cover the pane, not the page. */}
                        <DialogScope container={pane}>
                            <PaneToastContext.Provider value={toasts}>
                                {children}
                            </PaneToastContext.Provider>
                        </DialogScope>
                    </PaneLayoutProvider>
                </div>
                {/* Last, so the first Tab lands on the open tab. */}
                {covers ? null : (
                    <div
                        role="separator"
                        aria-orientation="vertical"
                        aria-label={t("ui.pane.resize")}
                        aria-valuemin={PANE_MIN_WIDTH}
                        aria-valuemax={max}
                        aria-valuenow={shown}
                        tabIndex={0}
                        className="group absolute inset-y-0 -left-1 z-30 w-2 cursor-col-resize touch-none outline-none"
                        {...edgeProps}
                    >
                        <ResizeEdgeLine active={dragging} />
                    </div>
                )}
            </aside>
        </div>
    )
}
