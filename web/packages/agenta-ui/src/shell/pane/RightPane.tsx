import {
    createContext,
    useCallback,
    useContext,
    useEffect,
    useId,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    type ReactNode,
} from "react"

import {createPortal} from "react-dom"

import type {HoverMenuItem} from "../../composed/controls/hover-menu-icon"
import {DialogScope} from "../../primitives/dialog-scope"

import {isFreeEscape, leaveAfterContent} from "./escape"
import type {PaneFeatures} from "./features"
import {PaneLayoutProvider, usePaneLayout, usePaneMode} from "./layoutContext"
import {PaneBar} from "./PaneBar"
import {PaneFrame} from "./PaneFrame"
import {clampPaneWidth, PANE_CLOSE_MS, PANE_DEFAULT_WIDTH} from "./paneMode"
import {PaneShell} from "./PaneShell"
import {PaneToastContext} from "./PaneToaster"
import {PaneViewHeader} from "./PaneViewHeader"
import type {PaneLayout} from "./types"

/** The page beside a docked pane keeps at least `content-sm`. */
const PAGE_MIN = 560
/** The content goes a moment after the frame has hidden it, never during the closing slide. */
const LINGER_MS = PANE_CLOSE_MS + 40
const WIDTH_KEY = "agenta:right-pane:width"

const readStoredWidth = () => {
    try {
        const stored = Number(window.localStorage.getItem(WIDTH_KEY))
        return stored ? clampPaneWidth(stored) : PANE_DEFAULT_WIDTH
    } catch {
        return PANE_DEFAULT_WIDTH
    }
}

interface ActivePane {
    id: string
    title: string
    full: boolean
    focusOnOpen: boolean
    close: () => void
}

interface RightPaneContextValue {
    slot: HTMLElement | null
    layout: PaneLayout
    features?: Partial<PaneFeatures>
    activeId: string | null
    /** Takes the slot, or changes what the pane that holds it says. */
    claim: (pane: ActivePane) => void
    release: (id: string) => void
}

const RightPaneContext = createContext<RightPaneContextValue | null>(null)

export interface RightPaneHostProps {
    /** For the pane only; the page beside it can hold a host of its own. */
    features?: Partial<PaneFeatures>
    children: ReactNode
}

/** The page and one pane slot, which `<RightPane>` fills; a pane that opens closes the last one. */
export function RightPaneHost({features, children}: RightPaneHostProps) {
    const [slot, setSlot] = useState<HTMLDivElement | null>(null)
    const [layout, setLayout] = useState<PaneLayout>({kind: "docked", size: "regular"})
    const [active, setActive] = useState<ActivePane | null>(null)
    // Written in `claim` and `release` themselves: two of them can run in one commit.
    const activeRef = useRef(active)
    const [width, setWidth] = useState(PANE_DEFAULT_WIDTH)
    // Before paint: a pane that is open at mount draws once, at its own width.
    useLayoutEffect(() => setWidth(readStoredWidth()), [])

    const claim = useCallback((pane: ActivePane) => {
        const previous = activeRef.current
        activeRef.current = pane
        if (previous && previous.id !== pane.id) previous.close()
        setActive(pane)
    }, [])
    const release = useCallback((id: string) => {
        if (activeRef.current?.id !== id) return
        activeRef.current = null
        setActive(null)
    }, [])

    const kind = usePaneMode({full: active?.full ?? false, features})
    const activeId = active?.id ?? null
    const value = useMemo(
        () => ({slot, layout, features, activeId, claim, release}),
        [slot, layout, features, activeId, claim, release],
    )
    const storeWidth = (next: number) => {
        setWidth(next)
        try {
            window.localStorage.setItem(WIDTH_KEY, String(next))
        } catch {
            // A private window: the width lasts this visit.
        }
    }
    return (
        <RightPaneContext.Provider value={value}>
            <PaneFrame
                open={active !== null}
                kind={kind}
                width={width}
                onWidthCommit={storeWidth}
                pageMinWidth={PAGE_MIN}
                label={active?.title ?? ""}
                onClose={() => activeRef.current?.close()}
                focusOnOpen={active?.focusOnOpen}
                page={children}
            >
                <ReportLayout onLayout={setLayout} />
                <div ref={setSlot} data-slot="right-pane-slot" className="contents" />
            </PaneFrame>
        </RightPaneContext.Provider>
    )
}

/** The slot's content is a portal of the page, so it cannot read the frame's own context. */
function ReportLayout({onLayout}: {onLayout: (layout: PaneLayout) => void}) {
    const layout = usePaneLayout()
    useEffect(() => onLayout(layout), [layout, onLayout])
    return null
}

export interface RightPaneProps {
    open: boolean
    onOpenChange: (open: boolean) => void
    /** Names the pane, and its one tab. */
    title: string
    mark?: ReactNode
    /** Full screen, with its button in the bar. */
    full?: {
        on: boolean
        onChange: (on: boolean) => void
        menu?: readonly HoverMenuItem[]
    }
    /** False: the content draws its own header. */
    header?: false
    /** Default true. False for a pane that opens with its page, or whose content focuses itself. */
    focusOnOpen?: boolean
    /** Mounted while the pane is open and until it is closed on screen. */
    children: ReactNode
}

/** Fills the right pane from anywhere under the host, and stays in its owner's tree. */
export function RightPane({
    open,
    onOpenChange,
    title,
    mark,
    full,
    header,
    focusOnOpen = true,
    children,
}: RightPaneProps) {
    const host = useContext(RightPaneContext)
    if (!host) throw new Error("RightPane must be used inside a RightPaneHost")
    const {slot, layout, features, activeId, claim, release} = host
    const id = useId()
    const panelId = useId()
    const onOpenChangeRef = useRef(onOpenChange)
    onOpenChangeRef.current = onOpenChange
    const close = useCallback(() => onOpenChangeRef.current(false), [])
    const fullOn = full?.on ?? false

    useEffect(() => {
        if (open) claim({id, title, full: fullOn, focusOnOpen, close})
    }, [open, claim, id, title, fullOn, focusOnOpen, close])
    useEffect(() => (open ? () => release(id) : undefined), [open, release, id])

    const [lingering, setLingering] = useState(false)
    const [wasOpen, setWasOpen] = useState(open)
    if (open !== wasOpen) {
        setWasOpen(open)
        setLingering(!open)
    }
    useEffect(() => {
        if (!lingering) return
        const timer = window.setTimeout(() => setLingering(false), LINGER_MS)
        return () => window.clearTimeout(timer)
    }, [lingering])

    // It mounts with the slot already on screen, so a field that focuses itself can.
    const shown = open ? activeId === id : lingering && activeId === null
    if (!slot || !shown) return null

    const bar =
        header === false ? null : layout.kind === "phone" ? (
            <PaneViewHeader
                crumbs={[{key: "pane", title: {kind: "text", text: title}}]}
                onBack={close}
            />
        ) : (
            <PaneBar
                tabs={[{id: "pane", label: title, mark, status: "idle", closable: false}]}
                active="pane"
                panelId={panelId}
                onActivate={() => undefined}
                fullScreen={
                    full
                        ? {
                              on: full.on,
                              onToggle: () => full.onChange(!full.on),
                              menu: full.menu,
                          }
                        : undefined
                }
                close={{onClose: close}}
            />
        )
    return createPortal(
        <div
            className="flex h-full min-h-0 w-full flex-col"
            onKeyDown={(event) => {
                if (isFreeEscape(event)) leaveAfterContent(event, close)
            }}
        >
            <PaneLayoutProvider layout={layout}>
                <DialogScope container={slot.closest("aside")}>
                    {/* Not the toasts of the page that owns it. */}
                    <PaneToastContext.Provider value={null}>
                        <PaneShell features={features} bar={bar}>
                            <div id={panelId} className="flex min-h-0 flex-1 flex-col">
                                {children}
                            </div>
                        </PaneShell>
                    </PaneToastContext.Provider>
                </DialogScope>
            </PaneLayoutProvider>
        </div>,
        slot,
    )
}
