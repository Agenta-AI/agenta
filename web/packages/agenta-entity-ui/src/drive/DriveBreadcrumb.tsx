import {Fragment, useLayoutEffect, useRef} from "react"

import {driveRootLabel} from "@agenta/entities/drive"
import {useT} from "@agenta/i18n"
import driveExplorerCatalog from "@agenta/i18n/catalogs/entityUi.driveExplorer"
import {SimpleTooltip} from "@agenta/ui/composed"
import {
    Breadcrumb,
    BreadcrumbItem,
    BreadcrumbLink,
    BreadcrumbList,
    BreadcrumbPage,
    BreadcrumbSeparator,
    Button,
} from "@agenta/ui/ui"
import {HardDrive, House} from "@phosphor-icons/react"

import {DriveFolderGlyph, DriveTypeMark} from "./DriveTypeMark"

/** A host's own crumbs: a parent before the drive, and the drive itself as the root. */
export interface DriveCrumbs {
    parent: {label: string; onNavigate: () => void}
    /** The drive's name, drawn with the `HardDrive` mark in place of "All files". */
    root: string
}

/** Clickable path breadcrumb: each folder segment (and the home root) navigates via `onNavigate`
 * (a folder path, "" = root). The last segment is the current file/folder (plain). Scrolls
 * horizontally rather than truncating, so every part stays reachable. `variant="icons"` is the
 * Files pane's row-1 crumb (house root, folder glyphs, a typed mark on a file leaf); there the
 * current part is the one exception: wider than the row, it ends in an ellipsis. */
export const DriveBreadcrumb = ({
    shown,
    rootLabel,
    onNavigate,
    variant = "default",
    isFile = false,
    crumbs,
    showParent = true,
}: {
    shown: string
    rootLabel: string
    onNavigate: (folderPath: string) => void
    variant?: "default" | "icons"
    /** The leaf is a file. */
    isFile?: boolean
    /** `variant="icons"` only: the parent crumb and the drive root of a drive's own page. */
    crumbs?: DriveCrumbs
    /** Off where the page's own Back bar already names the parent (a phone). */
    showParent?: boolean
}) => {
    const t = useT(driveExplorerCatalog)
    const segs = shown.split("/").filter(Boolean)
    // A path wider than the row shows its end: the current folder or file. Again whenever the row
    // resizes (the pane widens, or a file view's tools take part of the line), or it would keep
    // showing a slice from the middle.
    const scrollRef = useRef<HTMLElement>(null)
    useLayoutEffect(() => {
        const el = scrollRef.current
        if (!el) return
        const toEnd = () => {
            el.scrollLeft = el.scrollWidth
        }
        toEnd()
        if (typeof ResizeObserver === "undefined") return
        const observer = new ResizeObserver(toEnd)
        observer.observe(el)
        return () => observer.disconnect()
    }, [shown])
    if (variant === "icons") {
        // `inline-flex` restated: BreadcrumbLink's `inline-block` would stack glyph over label. Every
        // part keeps text-label's weight; the current one shows by its color (TYPE-05).
        const crumbLink =
            "inline-flex h-control-xs items-center gap-1.5 px-1.5 py-0 text-label text-muted-foreground"
        // The current part: never wider than the row, so a long name ends in an ellipsis while the
        // parts before it scroll out on the left.
        const currentItem = "min-w-0 max-w-full"
        const currentPage =
            "flex h-control-xs min-w-0 items-center gap-1.5 px-1.5 py-0 [&>svg]:shrink-0"
        const currentLabel = (label: string) => (
            <span className="truncate" title={label}>
                {label}
            </span>
        )
        return (
            <Breadcrumb
                className="min-w-0 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                ref={scrollRef}
            >
                {/* Parts before the current one never shrink: a long path scrolls them out. */}
                <BreadcrumbList className="flex-nowrap gap-0.5 whitespace-nowrap text-label sm:gap-0.5 [&>li]:shrink-0">
                    {crumbs && showParent ? (
                        <>
                            <BreadcrumbItem>
                                <BreadcrumbLink asChild>
                                    <Button
                                        variant="ghost"
                                        size="sm"
                                        onClick={crumbs.parent.onNavigate}
                                        className={crumbLink}
                                    >
                                        {crumbs.parent.label}
                                    </Button>
                                </BreadcrumbLink>
                            </BreadcrumbItem>
                            <BreadcrumbSeparator className="mx-0.5 h-auto text-muted-foreground" />
                        </>
                    ) : null}
                    <BreadcrumbItem className={segs.length === 0 ? currentItem : undefined}>
                        {crumbs ? (
                            segs.length === 0 ? (
                                <BreadcrumbPage className={currentPage}>
                                    <HardDrive size={14} />
                                    {currentLabel(crumbs.root)}
                                </BreadcrumbPage>
                            ) : (
                                <BreadcrumbLink asChild>
                                    <Button
                                        variant="ghost"
                                        size="sm"
                                        onClick={() => onNavigate("")}
                                        className={crumbLink}
                                    >
                                        <HardDrive size={14} />
                                        {crumbs.root}
                                    </Button>
                                </BreadcrumbLink>
                            )
                        ) : segs.length === 0 ? (
                            <BreadcrumbPage className={currentPage}>
                                <House size={14} />
                                {currentLabel(t("entityUi.driveExplorer.allFiles"))}
                            </BreadcrumbPage>
                        ) : (
                            <SimpleTooltip title={t("entityUi.driveExplorer.allFiles")}>
                                <BreadcrumbLink asChild>
                                    <Button
                                        variant="ghost"
                                        size="sm"
                                        onClick={() => onNavigate("")}
                                        aria-label={t("entityUi.driveExplorer.allFiles")}
                                        className={crumbLink}
                                    >
                                        <House size={14} />
                                    </Button>
                                </BreadcrumbLink>
                            </SimpleTooltip>
                        )}
                    </BreadcrumbItem>
                    {segs.map((seg, i) => {
                        const path = segs.slice(0, i + 1).join("/")
                        const isLast = i === segs.length - 1
                        return (
                            <Fragment key={path}>
                                <BreadcrumbSeparator className="mx-0.5 h-auto text-muted-foreground" />
                                <BreadcrumbItem className={isLast ? currentItem : undefined}>
                                    {isLast ? (
                                        <BreadcrumbPage className={currentPage}>
                                            {isFile ? (
                                                <DriveTypeMark path={path} size="mini" />
                                            ) : (
                                                <DriveFolderGlyph open size={14} />
                                            )}
                                            {currentLabel(seg)}
                                        </BreadcrumbPage>
                                    ) : (
                                        <BreadcrumbLink asChild>
                                            <Button
                                                variant="ghost"
                                                size="sm"
                                                onClick={() => onNavigate(path)}
                                                className={crumbLink}
                                            >
                                                <DriveFolderGlyph
                                                    open
                                                    size={14}
                                                    className="!text-current"
                                                />
                                                {seg}
                                            </Button>
                                        </BreadcrumbLink>
                                    )}
                                </BreadcrumbItem>
                            </Fragment>
                        )
                    })}
                </BreadcrumbList>
            </Breadcrumb>
        )
    }
    return (
        <div
            className="flex min-w-0 items-center gap-1 overflow-x-auto whitespace-nowrap text-meta text-muted-foreground"
            title={shown}
        >
            <button
                type="button"
                onClick={() => onNavigate("")}
                aria-label={rootLabel}
                title={rootLabel}
                // Explicit text-meta: preflight is OFF, so <button>s DON'T inherit the parent
                // font-size — without this the clickable crumbs render larger than the current-crumb
                // span, so a segment appears to change size as you navigate (it becomes a button).
                className="flex shrink-0 cursor-pointer items-center gap-1 rounded-sm border-0 bg-transparent p-0 text-meta text-muted-foreground hover:text-foreground"
            >
                <House size={12} />
                {/* Label the root "root" only when it's alone — a bare home icon reads as empty. Once
                    there's a path the icon stays bare (the segments give the context). */}
                {segs.length === 0 ? (
                    <span className="font-mono">{t("entityUi.driveExplorer.root")}</span>
                ) : null}
            </button>
            {segs.map((seg, i) => {
                const path = segs.slice(0, i + 1).join("/")
                const isLast = i === segs.length - 1
                return (
                    <span key={path} className="flex shrink-0 items-center gap-1">
                        <span className="text-muted-foreground">/</span>
                        {isLast ? (
                            <span className="font-mono text-meta">{seg}</span>
                        ) : (
                            // text-meta: preflight OFF → this <button> won't inherit the parent size, so
                            // without it the ancestor crumbs render bigger than the current span.
                            <button
                                type="button"
                                onClick={() => onNavigate(path)}
                                className="cursor-pointer rounded-sm border-0 bg-transparent p-0 font-mono text-meta text-muted-foreground hover:text-foreground hover:underline"
                            >
                                {seg}
                            </button>
                        )}
                    </span>
                )
            })}
        </div>
    )
}

export {driveRootLabel}
