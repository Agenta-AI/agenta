import * as React from "react"

import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {ArrowLeftIcon, XIcon} from "@phosphor-icons/react"
import {createPortal} from "react-dom"

import {
    COMPACT_WINDOW_QUERY,
    useIsExpandedWindow,
    useWindowMatch,
} from "../../foundation/hooks/useWindowMatch"
import {cn} from "../../foundation/utils/cn"
import {Button} from "../../primitives/button"
import {ResizeEdgeLine} from "../../primitives/resize-edge"
import {Sheet, SheetContent, SheetTitle} from "../../primitives/sheet"

/**
 * The right pane (LAYOUT-04): one slot of the layout that any page, component or package can
 * fill. The shell mounts `RightPaneHost` once; anything under it renders `<RightPane>` where it
 * lives, and the content shows in the slot. The content stays in its owner's tree (its state,
 * context and atoms keep working) and unmounts with it, so no pane outlives its page.
 *
 * One thing at a time: a pane that opens closes the one before it (its `onOpenChange(false)`).
 * Docked beside the content on an expanded window, an overlay with the scrim on a medium one, a
 * full-page drill-in with Back on a compact one. Without a host it is always the overlay. The
 * content lives in one DOM node that moves between those frames, so a window crossing the
 * breakpoint keeps it (and a draft in it) mounted.
 */

/** `panel-side` is the narrowest the pane goes. */
const MIN_WIDTH = 320
/** The content keeps `CONTENT_MIN`, so that room is the real limit on a large screen. */
const MAX_WIDTH = 2400
/** The content beside a docked pane keeps at least `content-sm`. */
const CONTENT_MIN = 560
const KEY_STEP = 16
/** A little over the longer closing slide (the sheet's 300ms; the docked pane's 200ms). */
const LINGER_MS = 340
const WIDTH_KEY = "agenta:right-pane:width"
const REDUCED_MOTION = "(prefers-reduced-motion: reduce)"

const clamp = (width: number, max: number) => Math.min(max, Math.max(MIN_WIDTH, Math.round(width)))

const readStoredWidth = () => {
    try {
        const stored = Number(window.localStorage.getItem(WIDTH_KEY))
        return stored ? clamp(stored, MAX_WIDTH) : MIN_WIDTH
    } catch {
        return MIN_WIDTH
    }
}

const storeWidth = (width: number) => {
    try {
        window.localStorage.setItem(WIDTH_KEY, String(width))
    } catch {
        // A private window: the width lasts this visit.
    }
}

const prefersReducedMotion = () =>
    typeof window !== "undefined" && Boolean(window.matchMedia?.(REDUCED_MOTION).matches)

interface RightPaneContextValue {
    slot: HTMLElement | null
    docked: boolean
    activeId: string | null
    claim: (id: string, close: () => void) => void
    release: (id: string) => void
    setFull: (id: string, full: boolean) => void
}

const RightPaneContext = React.createContext<RightPaneContextValue | null>(null)

/**
 * The slot. Wraps the page beside it; the slot opens to the pane's width only while a pane is
 * docked, sliding on the theme's base duration (none with reduced motion). Its left edge is a
 * resize handle: drag it, or focus it and use the arrow keys; a double click resets it. The
 * width is remembered per browser and never leaves the content under `content-sm`.
 */
export function RightPaneHost({children}: {children: React.ReactNode}) {
    const docked = useIsExpandedWindow()
    const t = useT(commonCatalog)
    const [slot, setSlot] = React.useState<HTMLDivElement | null>(null)
    const [active, setActive] = React.useState<{id: string; close: () => void} | null>(null)
    const [width, setWidth] = React.useState(MIN_WIDTH)
    const [resizing, setResizing] = React.useState(false)
    const [rowWidth, setRowWidth] = React.useState(0)
    const row = React.useRef<HTMLDivElement>(null)
    // Written in `claim`/`release` themselves: two of them can run in one commit.
    const activeRef = React.useRef(active)

    React.useEffect(() => setWidth(readStoredWidth()), [])
    React.useEffect(() => {
        const el = row.current
        if (!el || typeof ResizeObserver === "undefined") return
        const observer = new ResizeObserver(([entry]) => setRowWidth(entry.contentRect.width))
        observer.observe(el)
        return () => observer.disconnect()
    }, [])

    const claim = React.useCallback((id: string, close: () => void) => {
        const previous = activeRef.current
        activeRef.current = {id, close}
        if (previous && previous.id !== id) previous.close()
        setActive(activeRef.current)
    }, [])
    const release = React.useCallback((id: string) => {
        if (activeRef.current?.id !== id) return
        activeRef.current = null
        setActive(null)
    }, [])
    // The pane that fills the row; it counts only while it is the active one.
    const [fullId, setFullId] = React.useState<string | null>(null)
    const setFull = React.useCallback((id: string, full: boolean) => {
        setFullId((current) => (full ? id : current === id ? null : current))
    }, [])
    const activeId = active?.id ?? null
    const value = React.useMemo(
        () => ({slot, docked, activeId, claim, release, setFull}),
        [slot, docked, activeId, claim, release, setFull],
    )

    // The widest the pane may go here: the content keeps `content-sm`.
    const maxWidth = rowWidth
        ? Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, rowWidth - CONTENT_MIN))
        : MAX_WIDTH
    const shownWidth = Math.min(width, maxWidth)
    const resizeTo = (next: number) => {
        const clamped = clamp(next, maxWidth)
        setWidth(clamped)
        storeWidth(clamped)
    }

    const drag = React.useRef<{x: number; width: number; frame: number} | null>(null)
    const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
        event.currentTarget.setPointerCapture(event.pointerId)
        drag.current = {x: event.clientX, width: shownWidth, frame: 0}
        setResizing(true)
    }
    const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
        const current = drag.current
        if (!current) return
        const x = event.clientX
        // One width per frame: a pointer reports faster than the page can lay out.
        cancelAnimationFrame(current.frame)
        current.frame = requestAnimationFrame(() =>
            // The handle is on the left edge: moving left widens the pane.
            setWidth(clamp(current.width + current.x - x, maxWidth)),
        )
    }
    const onPointerUp = () => {
        const current = drag.current
        if (!current) return
        cancelAnimationFrame(current.frame)
        drag.current = null
        setResizing(false)
        setWidth((latest) => {
            storeWidth(latest)
            return latest
        })
    }
    const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
        if (event.key === "ArrowLeft") resizeTo(shownWidth + KEY_STEP)
        else if (event.key === "ArrowRight") resizeTo(shownWidth - KEY_STEP)
        else if (event.key === "Home") resizeTo(MIN_WIDTH)
        else if (event.key === "End") resizeTo(maxWidth)
        else return
        event.preventDefault()
    }

    const shown = docked && Boolean(activeId)
    const full = shown && fullId === activeId && rowWidth > 0
    const slide =
        "transition-[width] duration-[var(--duration-base)] ease-[var(--ease-out)] motion-reduce:transition-none"

    return (
        <RightPaneContext.Provider value={value}>
            <div ref={row} className="relative flex h-full min-w-0">
                {/* Full, the pane covers the page, which keeps its layout and scroll underneath. */}
                <div className="isolate min-w-0 flex-1" inert={full}>
                    {children}
                </div>
                {/* Width 0 when shut, so the content gives the room back; only the inner frame
                    clips, so the resize handle can straddle the edge. */}
                <div
                    style={{width: shown ? shownWidth : 0}}
                    className={cn(
                        "relative h-full shrink-0",
                        docked ? "block" : "hidden",
                        !resizing && slide,
                    )}
                >
                    <div
                        style={{width: full ? rowWidth : "100%"}}
                        className={cn(
                            "absolute inset-y-0 right-0 z-sticky flex justify-end overflow-hidden",
                            !resizing && slide,
                        )}
                    >
                        <div
                            ref={setSlot}
                            data-slot="right-pane-slot"
                            data-full={full || undefined}
                            // Grows with the frame on expand; the pane width again at once on the way back.
                            style={{width: full ? "100%" : shownWidth}}
                            className="flex h-full shrink-0 flex-col border-0 border-l border-solid border-border-muted bg-background"
                        />
                    </div>
                    {shown && !full ? (
                        <div
                            role="separator"
                            aria-orientation="vertical"
                            aria-label={t("common.resizePane")}
                            aria-valuenow={shownWidth}
                            aria-valuemin={MIN_WIDTH}
                            aria-valuemax={maxWidth}
                            tabIndex={0}
                            onPointerDown={onPointerDown}
                            onPointerMove={onPointerMove}
                            onPointerUp={onPointerUp}
                            onPointerCancel={onPointerUp}
                            onKeyDown={onKeyDown}
                            onDoubleClick={() => resizeTo(MIN_WIDTH)}
                            className="group absolute inset-y-0 left-0 z-sticky w-2 -translate-x-1/2 cursor-col-resize touch-none outline-none"
                        >
                            {/* A 2px line on hover, focus and drag; the 8px strip is the target. */}
                            <ResizeEdgeLine active={resizing} />
                        </div>
                    ) : null}
                </div>
            </div>
        </RightPaneContext.Provider>
    )
}

/** The pane's header: Back on a compact window (a drill-in), Close elsewhere. */
function RightPaneHeader({
    titleId,
    title,
    back,
    onClose,
    overlay = false,
    actions,
}: {
    titleId: string
    title: React.ReactNode
    actions?: React.ReactNode
    back: boolean
    onClose: () => void
    /** In the overlay the dialog's own title names it, so the visible one stays out of the tree. */
    overlay?: boolean
}) {
    const t = useT(commonCatalog)
    return (
        <div className="flex h-header shrink-0 items-center gap-2 px-4 sm:px-6">
            {back ? (
                <Button
                    variant="ghost"
                    size="icon-compact"
                    className="-ml-1.5"
                    aria-label={t("common.back")}
                    onClick={onClose}
                >
                    <ArrowLeftIcon />
                </Button>
            ) : null}
            <span
                id={titleId}
                aria-hidden={overlay || undefined}
                className="min-w-0 flex-1 truncate text-label text-foreground"
            >
                {title}
            </span>
            {actions}
            {back ? null : (
                <Button
                    variant="ghost"
                    size="icon-compact"
                    className="-mr-1.5"
                    aria-label={t("common.close")}
                    onClick={onClose}
                >
                    <XIcon />
                </Button>
            )}
        </div>
    )
}

/** Puts the pane's one content node into whichever frame shows it, without remounting it. */
function ContentMount({node}: {node: HTMLElement}) {
    const attach = React.useCallback(
        (el: HTMLDivElement | null) => {
            if (el && node.parentNode !== el) el.appendChild(node)
        },
        [node],
    )
    return <div ref={attach} className="flex min-h-0 flex-1 flex-col" />
}

export interface RightPaneProps {
    open: boolean
    onOpenChange: (open: boolean) => void
    /** Names what the pane shows ("Ask about automations", the item's name). */
    title: React.ReactNode
    /** Controls at the end of the header, before Close: the pane's own actions ("Add"). */
    actions?: React.ReactNode
    /** Mounted while open and through the closing slide; the body has no padding, so set your own. */
    children: React.ReactNode
    /**
     * Docked, move focus into the pane when it opens (default). `false` for a pane that opens
     * with its page, so the page's own first field keeps the focus.
     */
    focusOnOpen?: boolean
    /** The content draws its own header (Back or Close included); `title` only names the pane. */
    headless?: boolean
    /** Fills the page instead of sitting beside it; the content offers the toggle. */
    full?: boolean
}

/** Fills the right pane from anywhere under the host. Renders nothing while closed. */
export function RightPane({
    open,
    onOpenChange,
    title,
    actions,
    children,
    focusOnOpen = true,
    headless = false,
    full = false,
}: RightPaneProps) {
    const host = React.useContext(RightPaneContext)
    const id = React.useId()
    const titleId = React.useId()
    const compact = useWindowMatch(COMPACT_WINDOW_QUERY)
    const onOpenChangeRef = React.useRef(onOpenChange)
    onOpenChangeRef.current = onOpenChange
    const claim = host?.claim
    const release = host?.release
    const setFull = host?.setFull
    // One node for the content, created on the client: it moves between the docked and overlay
    // frames, so the content is never remounted when the window crosses the breakpoint.
    const [node] = React.useState(() => {
        if (typeof document === "undefined") return null
        const el = document.createElement("div")
        el.className = "flex min-h-0 flex-1 flex-col"
        return el
    })

    React.useEffect(() => {
        if (!open || !claim || !release) return
        claim(id, () => onOpenChangeRef.current(false))
        return () => release(id)
    }, [open, claim, release, id])

    React.useEffect(() => {
        if (!open || !setFull) return
        setFull(id, full)
        return () => setFull(id, false)
    }, [open, full, setFull, id])

    // The closing pane keeps its content through the slide, then lets it go.
    const [lingering, setLingering] = React.useState(false)
    const wasOpen = React.useRef(open)
    React.useEffect(() => {
        const closed = wasOpen.current && !open
        wasOpen.current = open
        if (!closed || prefersReducedMotion()) {
            setLingering(false)
            return
        }
        setLingering(true)
        const timer = window.setTimeout(() => setLingering(false), LINGER_MS)
        return () => window.clearTimeout(timer)
    }, [open])

    const docked = Boolean(host?.docked && host.slot)
    const isActive = !host || host.activeId === id
    const dockedShown = docked && (isActive || (lingering && host?.activeId === null))

    // Docked, focus moves into the pane when it opens and back to where it was when it closes.
    const asideRef = React.useRef<HTMLElement>(null)
    const returnFocus = React.useRef<HTMLElement | null>(null)
    const dockedOpen = open && dockedShown
    const focusOnOpenRef = React.useRef(focusOnOpen)
    focusOnOpenRef.current = focusOnOpen
    // Taken when the pane opens, before its content can move the focus (a composer that focuses itself).
    React.useLayoutEffect(() => {
        if (open) returnFocus.current = document.activeElement as HTMLElement | null
    }, [open])
    const wasDockedOpen = React.useRef(false)
    React.useEffect(() => {
        const closed = wasDockedOpen.current && !dockedOpen
        wasDockedOpen.current = dockedOpen
        if (dockedOpen) {
            if (focusOnOpenRef.current) asideRef.current?.focus({preventScroll: true})
            return
        }
        if (!closed) return
        // The content may already be gone when Close inside it unmounted it: focus is then on body.
        const active = document.activeElement
        if (node?.contains(active) || active === document.body) {
            returnFocus.current?.focus({preventScroll: true})
        }
        returnFocus.current = null
    }, [dockedOpen, node])
    // A native listener: the content is a React portal, so its keys skip the aside's React handlers.
    React.useEffect(() => {
        const aside = asideRef.current
        if (!dockedOpen || !aside) return
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key !== "Escape" || event.isComposing) return
            // Decide after the content's own Escape listeners on document and window have run.
            setTimeout(() => {
                if (!event.defaultPrevented) onOpenChangeRef.current(false)
            })
        }
        aside.addEventListener("keydown", onKeyDown)
        return () => aside.removeEventListener("keydown", onKeyDown)
    }, [dockedOpen])

    if (!node || (!open && !lingering)) return null
    const close = () => onOpenChange(false)
    const content = createPortal(
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">{children}</div>,
        node,
    )

    if (docked) {
        if (!dockedShown || !host?.slot) return content
        return (
            <>
                {content}
                {createPortal(
                    <aside
                        ref={asideRef}
                        tabIndex={-1}
                        aria-labelledby={headless ? undefined : titleId}
                        aria-label={headless && typeof title === "string" ? title : undefined}
                        className="flex min-h-0 flex-1 flex-col outline-none"
                    >
                        {headless ? null : (
                            <RightPaneHeader
                                titleId={titleId}
                                title={title}
                                actions={actions}
                                back={false}
                                onClose={close}
                            />
                        )}
                        <ContentMount node={node} />
                    </aside>,
                    host.slot,
                )}
            </>
        )
    }

    // Under a host, only the active pane shows; the Sheet stays mounted to play its closing slide.
    return (
        <>
            {content}
            <Sheet open={open && isActive} onOpenChange={onOpenChange}>
                <SheetContent
                    side="right"
                    aria-describedby={undefined}
                    // Radix returns focus only to a Dialog Trigger, and the opener is not one.
                    onCloseAutoFocus={(event) => {
                        const target = returnFocus.current
                        returnFocus.current = null
                        if (!target?.isConnected) return
                        event.preventDefault()
                        target.focus({preventScroll: true})
                    }}
                    className={
                        compact
                            ? "inset-0 w-full max-w-none rounded-none"
                            : cn(
                                  // Clips the content to the floating sheet's rounded corners.
                                  "max-w-none overflow-hidden bg-background",
                                  // Full, it floats 8px in from each edge; `sm:` beats the kit's `sm:max-w-sm`.
                                  full ? "w-[calc(100%-1rem)] sm:max-w-none" : "w-panel-side",
                              )
                    }
                >
                    <SheetTitle className="sr-only">{title}</SheetTitle>
                    {headless ? null : (
                        <RightPaneHeader
                            titleId={titleId}
                            title={title}
                            actions={actions}
                            back={compact}
                            onClose={close}
                            overlay
                        />
                    )}
                    <ContentMount node={node} />
                </SheetContent>
            </Sheet>
        </>
    )
}
