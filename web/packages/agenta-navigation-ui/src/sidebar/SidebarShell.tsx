import {
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
    type CSSProperties,
    type MouseEvent,
} from "react"

import {useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import {
    setSidebarManualOrderAtom,
    SIDEBAR_COLLAPSED_WIDTH,
    sidebarWidthAtom,
    useSidebarResize,
} from "@agenta/navigation"
import {
    selectedRowKey,
    type SidebarPagesSection,
    type SidebarScope,
    type SidebarSurface,
} from "@agenta/navigation/sidebar"
import {useIsTouch, useWindowMatch} from "@agenta/ui/hooks"
import {Alert, cn} from "@agenta/ui/ui"
import {useAtom, useSetAtom, type PrimitiveAtom} from "jotai"
import {useReducedMotion} from "motion/react"

import {PAGES_ZONE, useSidebarDrag, type SidebarDropHandlers} from "./drag"
import {PageList} from "./PageList"
import {sessionRenameAtom} from "./rename"
import {ResizeEdge} from "./ResizeEdge"
import {ScrollArea} from "./ScrollArea"
import {SessionList} from "./SessionList"
import {SidebarErrorBoundary} from "./SidebarErrorBoundary"
import {SidebarToaster} from "./SidebarToaster"
import {HeaderToolsContext, SidebarViewContext} from "./view"

/** Longer than the width's transition: ends a toggle whose transition never reports its end. */
const SETTLE_MS = 420

export interface SidebarShellProps {
    scope: SidebarScope
    surface: SidebarSurface
    collapsedAtom: PrimitiveAtom<boolean>
    /** The router's path, for the open row. */
    path: string
    /** One sidebar replaced another: it slides in from this side. */
    enterFrom?: "start" | "end"
    /** An overlay closes itself. */
    onDismiss?: () => void
    /** A link of the sidebar was followed. */
    onNavigate?: () => void
}

/** Pages move and hide through their own section; sessions and headings keep their manual order. */
const useDropHandlers = (pages?: SidebarPagesSection): SidebarDropHandlers => {
    const setOrder = useSetAtom(setSidebarManualOrderAtom)
    const arrange = pages?.arrange
    const visible = pages?.items.map((page) => page.key) ?? []
    const hidden = arrange?.hidden.map((page) => page.key) ?? []
    return {
        order: (zone, ids) => {
            if (zone !== PAGES_ZONE) return setOrder({zone, ids})
            // A short window shows only the first pages: the others follow them.
            arrange?.onArrange(
                [...ids, ...visible.filter((key) => !ids.includes(key))],
                hidden.filter((key) => !ids.includes(key)),
            )
        },
        hide: (id) =>
            arrange?.onArrange(
                visible.filter((key) => key !== id),
                [...hidden, id],
            ),
    }
}

/** The column's layout leads an opening and trails a closing, so the moving edge only clips it. */
const useCollapseMotion = (collapsed: boolean) => {
    const reduced = Boolean(useReducedMotion())
    const [shown, setShown] = useState(collapsed)
    const [moving, setMoving] = useState(false)
    const [last, setLast] = useState(collapsed)
    if (collapsed !== last) {
        setLast(collapsed)
        setMoving(!reduced)
        if (!collapsed || reduced) setShown(collapsed)
    }
    const settle = useCallback(() => {
        setMoving(false)
        setShown(collapsed)
    }, [collapsed])
    useEffect(() => {
        if (!moving) return
        const timer = setTimeout(settle, SETTLE_MS)
        return () => clearTimeout(timer)
    }, [moving, settle])
    return {shown, moving, settle}
}

/** Below this height the pages and the sessions do not fit one above the other. */
const SHORT_WINDOW_QUERY = "(max-height: 559px)"

/** Any of the app's sidebars: its header, its pages, its sessions and its footer. */
export const SidebarShell = ({
    scope,
    surface,
    collapsedAtom,
    path,
    enterFrom,
    onDismiss,
    onNavigate,
}: SidebarShellProps) => {
    const t = useT(sidebarCatalog)
    const docked = surface === "docked"
    const [storedCollapsed, setCollapsed] = useAtom(collapsedAtom)
    const collapsed = docked && storedCollapsed
    const [box, setBox] = useState<HTMLDivElement | null>(null)
    const railRef = useRef<HTMLDivElement | null>(null)
    const contentRef = useRef<HTMLDivElement>(null)
    const {width, handleProps} = useSidebarResize({railRef, contentRef, collapsed, setCollapsed})
    const setWidth = useSetAtom(sidebarWidthAtom)
    const {shown, moving, settle} = useCollapseMotion(collapsed)
    const shortWindow = useWindowMatch(SHORT_WINDOW_QUERY)
    const phone = surface === "phone"
    const short = phone || shortWindow
    const touch = useIsTouch() || phone

    const view = useMemo(
        () => ({collapsed: shown, surface, short, onDismiss}),
        [onDismiss, short, shown, surface],
    )
    const selection = scope.useSelection(view)
    const sections = scope.useSections(view)
    const pageSections = sections.filter((section) => section.kind === "pages")
    const list = sections.find((section) => section.kind === "list")
    const selectedKey = selectedRowKey(sections, selection, path)
    const onSelect = selection.mode === "controlled" ? selection.onSelect : undefined
    const moved = useSidebarDrag(
        box,
        useDropHandlers(pageSections.find((section) => section.arrange)),
    )

    const pages = pageSections.map((section) => (
        <PageList
            key={section.key}
            section={section}
            selectedKey={selectedKey}
            onSelect={onSelect}
        />
    ))
    const captioned = pageSections.some((section) => section.title)
    const underBack = captioned && docked && !shown
    const pagesBox = cn(
        "flex flex-col",
        captioned ? "pb-3" : "gap-[var(--sb-gap)]",
        captioned && (underBack ? "gap-3" : phone ? "gap-5" : "gap-4"),
        captioned && shown && "pt-0.5",
    )
    const sessions =
        list && !shown ? <SessionList section={list} selectedKey={selectedKey} /> : null
    // With no session there is nothing to find; a list that failed has nothing to filter.
    const tools =
        phone && list && list.state.kind !== "empty" ? (
            <>
                {list.search}
                {list.state.kind === "failed" ? null : list.action?.button}
            </>
        ) : null
    const {header: Header, footer: Footer} = scope
    // Settings has only pages and scrolls them; so does a short window, with the sessions.
    const oneScroller = short || !list || shown

    // An overlay opens at its top, and a rename in it ends with it.
    const keepAs = docked && !shown ? scope.id : undefined
    const setRename = useSetAtom(sessionRenameAtom)
    useEffect(() => (docked ? undefined : () => setRename(null)), [docked, setRename])

    const setRail = useCallback((node: HTMLDivElement | null) => {
        railRef.current = node
        setBox(node)
    }, [])
    const onClick = (event: MouseEvent) => {
        if (event.target instanceof Element && event.target.closest("a")) onNavigate?.()
    }

    return (
        <SidebarViewContext.Provider value={view}>
            <div
                ref={setRail}
                data-surface={surface}
                data-touch={touch || undefined}
                data-collapsed={shown || undefined}
                onClick={onNavigate ? onClick : undefined}
                style={
                    {
                        // A drag repaints the width here, with no React render.
                        "--ag-sidebar-w": docked
                            ? `${collapsed ? SIDEBAR_COLLAPSED_WIDTH : width}px`
                            : "100%",
                    } as CSSProperties
                }
                className={cn(
                    "ag-sb group/rail relative [&[data-resizing=true]_*]:!transition-none",
                    !docked && "h-full rounded-[inherit]",
                )}
            >
                <aside
                    aria-label={t("sidebar.label")}
                    onTransitionEnd={(event) => {
                        if (event.target === event.currentTarget && event.propertyName === "width")
                            settle()
                    }}
                    className={cn(
                        "w-[var(--ag-sidebar-w)] bg-muted transition-[width] duration-slow ease-in-out motion-reduce:transition-none",
                        docked
                            ? "sticky box-border border-0 border-r border-solid border-border-muted top-[var(--ag-top-bars-h,0px)] h-[calc(100dvh-var(--ag-top-bars-h,0px))] group-data-[snap]/rail:overflow-hidden"
                            : "h-full overflow-hidden rounded-[inherit]",
                        moving && "overflow-hidden",
                    )}
                >
                    <div
                        ref={contentRef}
                        style={moving && !shown ? {width: width - 1} : undefined}
                        className={cn(
                            "relative flex h-full w-full flex-col transition-opacity duration-fast motion-reduce:transition-none group-data-[snap]/rail:w-[var(--ag-snap-w)]",
                            moving && collapsed && "opacity-0",
                            phone &&
                                "pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)]",
                            enterFrom && `ag-sb-slide-${enterFrom}`,
                        )}
                    >
                        <SidebarErrorBoundary
                            fallback={
                                <Alert
                                    type="error"
                                    showIcon
                                    className="m-2"
                                    message={t("sidebar.crashed")}
                                />
                            }
                        >
                            <HeaderToolsContext.Provider value={tools}>
                                <Header {...view} />
                            </HeaderToolsContext.Provider>
                            {oneScroller ? (
                                <ScrollArea
                                    onReachEnd={list?.onReachEnd}
                                    keepAs={keepAs}
                                    openKey={selectedKey}
                                >
                                    {/* A margin, not the scroller's padding: a stuck heading would stop under that. */}
                                    <nav
                                        aria-label={t("sidebar.pages")}
                                        className={cn(
                                            !underBack && (phone ? "mt-2" : "mt-1"),
                                            pagesBox,
                                        )}
                                    >
                                        {pages}
                                    </nav>
                                    {sessions ? (
                                        <div className={phone ? "pt-5" : "pt-4"}>{sessions}</div>
                                    ) : null}
                                </ScrollArea>
                            ) : (
                                <>
                                    <nav
                                        aria-label={t("sidebar.pages")}
                                        className={cn("shrink-0 pt-1", pagesBox)}
                                    >
                                        {pages}
                                    </nav>
                                    <ScrollArea
                                        onReachEnd={list.onReachEnd}
                                        keepAs={keepAs}
                                        openKey={selectedKey}
                                        className="mt-2 [&>div]:pt-2"
                                    >
                                        {sessions}
                                    </ScrollArea>
                                </>
                            )}
                            <Footer {...view} />
                            {shown ? null : <SidebarToaster place={phone ? "phone" : "footer"} />}
                        </SidebarErrorBoundary>
                    </div>
                </aside>
                <span role="status" className="sr-only">
                    {moved}
                </span>
                {/* Outside <aside>, which the page would cover. */}
                {shown ? <SidebarToaster place="rail" /> : null}
                {docked ? (
                    <ResizeEdge
                        {...handleProps}
                        width={width}
                        onWidth={setWidth}
                        collapsed={collapsed}
                    />
                ) : null}
            </div>
        </SidebarViewContext.Provider>
    )
}
