import {useEffect, useLayoutEffect, useRef, useState, type ReactElement} from "react"

import {useT} from "@agenta/i18n"
import paneCatalog from "@agenta/i18n/catalogs/ui.pane"
import {CaretDownIcon, CaretRightIcon} from "@phosphor-icons/react"

import {SimpleTooltip} from "../../composed/feedback/simple-tooltip"
import {cn} from "../../foundation/utils/cn"
import {DotsIcon} from "../../icons/dots-icons"
import {
    Breadcrumb,
    BreadcrumbItem,
    BreadcrumbList,
    BreadcrumbPage,
    BreadcrumbSeparator,
} from "../../primitives/breadcrumb"
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from "../../primitives/dropdown-menu"
import {SkeletonBlock} from "../../primitives/skeleton"

import {usePaneLayout} from "./layoutContext"
import type {PaneCrumb, PaneCrumbTitle, PaneLayout} from "./types"

/** How many levels show before the middle ones fold into "…". */
const visibleLevels = (layout: PaneLayout): number => {
    switch (layout.kind) {
        case "docked":
            return layout.size === "narrow" ? 2 : 3
        case "page":
            return 4
        case "phone":
            return 1
    }
}

/** The first level and the last ones stay; what is between them folds. */
const foldCrumbs = <T,>(crumbs: readonly T[], max: number) => {
    if (crumbs.length <= max) return {head: crumbs, folded: [], tail: []}
    const head = crumbs.slice(0, 1)
    const tail = crumbs.slice(crumbs.length - Math.max(1, max - 1))
    return {head, folded: crumbs.slice(1, crumbs.length - tail.length), tail}
}

export const crumbText = (title: PaneCrumbTitle): string | null =>
    title.kind === "text" || title.kind === "menu" ? title.text : null

const CRUMB_BUTTON =
    "-mx-1 min-w-0 max-w-32 cursor-pointer truncate rounded-sm border-0 bg-transparent px-1 py-0 font-[inherit] text-label font-normal leading-5 text-muted-foreground transition-colors duration-[var(--duration-fast)] hover:bg-accent hover:text-foreground focus-ring-inset"

/** The path of a view: "Agent > Integrations > Zendesk". */
export function PaneBreadcrumb({crumbs}: {crumbs: readonly PaneCrumb[]}) {
    const t = useT(paneCatalog)
    const list = useRef<HTMLOListElement>(null)
    const [width, setWidth] = useState(0)
    useEffect(() => {
        const box = list.current?.parentElement?.parentElement
        if (!box || typeof ResizeObserver === "undefined") return
        const observer = new ResizeObserver(() => setWidth(box.offsetWidth))
        observer.observe(box)
        return () => observer.disconnect()
    }, [])
    // The middle levels fold before the current title gives up room.
    const path = `${width}/${crumbs.map(({key, title}) => crumbText(title) ?? key).join("/")}`
    const [crowded, setCrowded] = useState<string | null>(null)
    useLayoutEffect(() => {
        const title = list.current?.querySelector('[aria-current="page"]')
        if (title && title.scrollWidth > title.clientWidth) setCrowded(path)
    }, [path])
    const levels = visibleLevels(usePaneLayout())
    const {head, folded, tail} = foldCrumbs(crumbs, crowded === path ? Math.min(2, levels) : levels)
    // A control of its own (a menu, a name field) cannot be a row of the "…" menu: it stays.
    const inMenu = folded.filter(({title}) => title.kind === "text" || title.kind === "loading")
    const kept = folded.filter((item) => !inMenu.includes(item))
    const currentKey = crumbs.at(-1)?.key
    const crumb = (item: PaneCrumb, first: boolean) => (
        <CrumbItem key={item.key} crumb={item} first={first} current={item.key === currentKey} />
    )
    return (
        <Breadcrumb className="min-w-0">
            <BreadcrumbList ref={list} className="min-w-0 flex-nowrap">
                {head.map((item, index) => crumb(item, index === 0))}
                {inMenu.length > 0 ? (
                    <>
                        <Separator />
                        <BreadcrumbItem className="shrink-0">
                            <DropdownMenu>
                                <DropdownMenuTrigger
                                    aria-label={t("ui.pane.moreLevels")}
                                    className={cn(CRUMB_BUTTON, "flex items-center")}
                                >
                                    <DotsIcon aria-hidden />
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="start">
                                    {inMenu.map((item) => (
                                        <DropdownMenuItem key={item.key} onSelect={item.onSelect}>
                                            <span className="min-w-0 truncate">
                                                {crumbText(item.title) ?? t("ui.pane.loadingTitle")}
                                            </span>
                                        </DropdownMenuItem>
                                    ))}
                                </DropdownMenuContent>
                            </DropdownMenu>
                        </BreadcrumbItem>
                    </>
                ) : null}
                {kept.map((item) => crumb(item, false))}
                {tail.map((item) => crumb(item, false))}
            </BreadcrumbList>
        </Breadcrumb>
    )
}

const Separator = () => (
    <BreadcrumbSeparator className="flex h-auto shrink-0 items-center [&>svg]:size-3.5">
        <CaretRightIcon aria-hidden />
    </BreadcrumbSeparator>
)

function CrumbItem({crumb, first, current}: {crumb: PaneCrumb; first: boolean; current: boolean}) {
    return (
        <>
            {first ? null : <Separator />}
            <BreadcrumbItem className={current ? "min-w-0" : "shrink-0"}>
                <CrumbTitle crumb={crumb} current={current} />
            </BreadcrumbItem>
        </>
    )
}

function CrumbTitle({crumb, current}: {crumb: PaneCrumb; current: boolean}) {
    const t = useT(paneCatalog)
    const {title, onSelect} = crumb
    switch (title.kind) {
        case "loading":
            return (
                <span
                    role="status"
                    aria-label={t("ui.pane.loadingTitle")}
                    aria-current={current ? "page" : undefined}
                    className="flex h-5 items-center"
                >
                    <SkeletonBlock className="h-3 w-20" />
                </span>
            )
        case "node":
            return <>{title.node}</>
        case "menu":
            return (
                <FullName text={title.text}>
                    {/* The span keeps the tooltip's trigger and the menu's trigger apart. */}
                    <span className="inline-flex max-w-full min-w-0">
                        <DropdownMenu>
                            <DropdownMenuTrigger
                                aria-label={title.label}
                                aria-current={current ? "page" : undefined}
                                className={cn(
                                    CRUMB_BUTTON,
                                    "flex max-w-full items-center gap-1",
                                    current && "text-foreground",
                                )}
                            >
                                <span className="min-w-0 truncate">{title.text}</span>
                                <CaretDownIcon aria-hidden className="ag-caret size-3 shrink-0" />
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="start" className="max-h-90">
                                {title.children}
                            </DropdownMenuContent>
                        </DropdownMenu>
                    </span>
                </FullName>
            )
        case "text":
            return (
                <FullName text={title.text}>
                    {onSelect && !current ? (
                        <button type="button" onClick={onSelect} className={CRUMB_BUTTON}>
                            {title.text}
                        </button>
                    ) : (
                        <BreadcrumbPage className="h-auto min-w-0 truncate text-label font-normal leading-5 text-foreground">
                            {title.text}
                        </BreadcrumbPage>
                    )}
                </FullName>
            )
    }
}

/** The whole name of a level that is cut. */
const FullName = ({text, children}: {text: string; children: ReactElement}) => (
    <SimpleTooltip title={text} side="bottom" onlyWhenCut>
        {children}
    </SimpleTooltip>
)
