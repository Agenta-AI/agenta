import {useEffect, useLayoutEffect, useRef, useState, type ReactElement} from "react"

import {useT} from "@agenta/i18n"
import paneCatalog from "@agenta/i18n/catalogs/ui.pane"

import {SimpleTooltip} from "../../composed/feedback/simple-tooltip"
import {FileName} from "../../composed/layout/file-name"
import {cn} from "../../foundation/utils/cn"
import {LIFT} from "../../foundation/utils/lift"
import {CaretDownIcon, CaretRightIcon} from "../../icons/centred-icons"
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
import {isNarrowPane} from "./paneMode"
import type {PaneCrumb, PaneCrumbTitle, PaneLayout} from "./types"

/** How many levels show before some fold into "…". */
const visibleLevels = (layout: PaneLayout): number => {
    switch (layout.kind) {
        case "docked":
            return 3
        case "page":
            return 4
        case "phone":
            return 1
    }
}

/** The levels between the first one and the last ones fold; with little room, the first one too. */
const foldCrumbs = <T,>(crumbs: readonly T[], levels: number, last: number, tight: boolean) => {
    if (crumbs.length <= levels) return {head: crumbs, folded: [], tail: []}
    const head = crumbs.slice(0, tight ? 0 : 1)
    const tail = crumbs.slice(-last)
    return {head, folded: crumbs.slice(head.length, crumbs.length - tail.length), tail}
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
    // Levels fold before the current title gives up room.
    const path = `${width}/${crumbs.map(({key, title}) => crumbText(title) ?? key).join("/")}`
    const [crowded, setCrowded] = useState<string | null>(null)
    useLayoutEffect(() => {
        const title = list.current?.querySelector('[aria-current="page"]')
        if (title && title.scrollWidth > title.clientWidth) setCrowded(path)
    }, [path])
    const layout = usePaneLayout()
    const levels = visibleLevels(layout)
    const few = Math.min(2, levels)
    const {head, folded, tail} =
        crowded === path
            ? foldCrumbs(crumbs, few, few, true)
            : foldCrumbs(crumbs, levels, Math.max(1, levels - 1), isNarrowPane(layout))
    // A control of its own (a menu, a name field) cannot be a row of the "…" menu: it stays.
    const inMenu = folded.filter(({title}) => title.kind === "text" || title.kind === "loading")
    const kept = folded.filter((item) => !inMenu.includes(item))
    const currentKey = crumbs.at(-1)?.key
    const crumb = (item: PaneCrumb, first: boolean) => (
        <CrumbItem key={item.key} crumb={item} first={first} current={item.key === currentKey} />
    )
    return (
        <Breadcrumb className="min-w-0 flex-1">
            <BreadcrumbList ref={list} className="min-w-0 flex-nowrap">
                {head.map((item, index) => crumb(item, index === 0))}
                {inMenu.length > 0 ? (
                    <>
                        {head.length > 0 ? <Separator /> : null}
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
                                            {item.icon}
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
                {[...kept, ...tail].map((item) => crumb(item, false))}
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
            <BreadcrumbItem
                className={cn(
                    current ? "min-w-0" : "shrink-0",
                    // A field takes the room up to the tools.
                    crumb.title.kind === "node" && "flex-1",
                )}
            >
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
        case "menu": {
            const menu = (
                <span className="-mx-1 inline-flex max-w-[calc(100%+8px)] min-w-0">
                    <DropdownMenu>
                        <DropdownMenuTrigger
                            aria-label={title.label}
                            aria-current={current ? "page" : undefined}
                            className={cn(
                                CRUMB_BUTTON,
                                "mx-0 flex max-w-full items-center gap-1",
                                current && "text-foreground",
                            )}
                        >
                            {title.isFile ? (
                                <FileName name={title.text} className={LIFT.label} />
                            ) : (
                                <span className={cn("min-w-0 truncate", LIFT.label)}>
                                    {title.text}
                                </span>
                            )}
                            <CaretDownIcon
                                aria-hidden
                                className="size-3 shrink-0 text-muted-foreground"
                            />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="start" className="max-h-90 w-55">
                            {title.children}
                        </DropdownMenuContent>
                    </DropdownMenu>
                </span>
            )
            // A file name has its own.
            return title.isFile ? menu : <FullName text={title.text}>{menu}</FullName>
        }
        case "text":
            return (
                <FullName text={title.text}>
                    {onSelect && !current ? (
                        <button
                            type="button"
                            onClick={onSelect}
                            className={cn(CRUMB_BUTTON, title.mono && "font-mono")}
                        >
                            {/* In its own box: the hover fill stays on whole pixels. */}
                            <span className={cn("block truncate", !title.mono && LIFT.label)}>
                                {title.text}
                            </span>
                        </button>
                    ) : (
                        <BreadcrumbPage
                            className={cn(
                                "h-auto min-w-0 truncate text-label font-normal leading-5 text-foreground",
                                title.mono ? "font-mono" : LIFT.label,
                            )}
                        >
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
