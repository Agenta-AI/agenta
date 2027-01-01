import {type KeyboardEvent, useCallback, useMemo, useRef} from "react"

import type {DriveListRow as Row} from "@agenta/entities/drive"
import {useT} from "@agenta/i18n"
import driveBrowserCatalog from "@agenta/i18n/catalogs/entityUi.driveBrowser"
import {cn, GlideList} from "@agenta/ui/ui"
import {useVirtualizer} from "@tanstack/react-virtual"

import {DriveDraftRow, DriveListRow} from "./DriveListRow"
import {RowSkeleton} from "./DriveSkeleton"
import {useDriveView} from "./driveView"
import {ENTRY_GLIDE, useEntryGlide} from "./useEntryGlide"
import {focusedEntry, useEntryKeys} from "./useEntryKeys"
import {usePinnedRow} from "./usePinnedRow"

const GAP = 2
const DRAFT = "draft"
const rowKey = (row: Row): string =>
    row.kind === "entry" ? row.node.path : `${row.kind}:${row.folder}`

/** The folder as rows: virtual, one Tab stop, one hover fill. */
export function DriveList({label, rows}: {label: string; rows: readonly Row[]}) {
    const t = useT(driveBrowserCatalog)
    const view = useDriveView()
    const scroller = useRef<HTMLDivElement>(null)
    const draft = view.naming?.kind === "new" ? view.naming : null
    const first = draft ? 1 : 0
    const height = view.touch ? 44 : 30
    const pinned = usePinnedRow()
    const virtual = useVirtualizer({
        count: rows.length + first,
        getScrollElement: () => scroller.current,
        estimateSize: () => height,
        gap: GAP,
        overscan: 12,
        rangeExtractor: pinned.rangeExtractor,
        getItemKey: (index) => {
            const row = rows[index - first]
            return row ? rowKey(row) : DRAFT
        },
    })
    const entries = useMemo(
        () => rows.flatMap((row, index) => (row.kind === "entry" ? [{row, index}] : [])),
        [rows],
    )
    const paths = useMemo(() => entries.map(({row}) => row.node.path), [entries])
    const scrollTo = useCallback(
        (at: number) => virtual.scrollToIndex((entries[at]?.index ?? 0) + first),
        [virtual, entries, first],
    )
    // A search narrows at once.
    const {gliding, added} = useEntryGlide(
        useMemo(() => [...(draft ? [DRAFT] : []), ...rows.map(rowKey)], [draft, rows]),
        view.searching,
    )
    const keys = useEntryKeys({
        root: scroller,
        paths,
        columns: 1,
        selected: view.selected,
        drafting: draft !== null,
        scrollTo,
    })
    const current = entries.find(({row}) => row.node.path === keys.current)
    pinned.row.current = current ? current.index + first : -1
    const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        if (event.defaultPrevented || keys.move(event)) return
        if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
        const path = focusedEntry(scroller.current)?.dataset.driveEntry
        const row = entries.find((entry) => entry.row.node.path === path)?.row
        const carets = view.page && !view.searching
        if (event.key === "ArrowRight" && row?.node.isFolder) {
            if (!carets) view.open(row.node)
            else if (!row.open) view.toggle(row.node.path)
        } else if (event.key === "ArrowLeft") {
            if (carets && row?.open) view.toggle(row.node.path)
            else view.goUp()
        } else return
        event.preventDefault()
    }
    return (
        <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto p-2" onKeyDown={onKeyDown}>
            <GlideList
                role={view.page ? "treegrid" : "grid"}
                aria-label={label}
                aria-rowcount={rows.length}
                ownSelected
                data-variant="flat"
                className="relative w-full"
                style={{height: virtual.getTotalSize()}}
                onFocus={keys.onFocus}
            >
                {virtual.getVirtualItems().map((item) => {
                    const row = rows[item.index - first]
                    return (
                        <div
                            key={item.key}
                            role="presentation"
                            className={cn(
                                "absolute left-0 w-full has-[[data-slot=input]]:z-10",
                                gliding && ENTRY_GLIDE,
                                added.has(String(item.key)) && "ag-pane-swap",
                            )}
                            style={{top: item.start, height}}
                        >
                            {!row && draft ? (
                                <DriveDraftRow item={draft.item} field={draft.field} />
                            ) : null}
                            {row?.kind === "entry" ? (
                                <DriveListRow
                                    node={row.node}
                                    depth={row.depth}
                                    open={row.open}
                                    tabbable={keys.current === row.node.path}
                                />
                            ) : null}
                            {row?.kind === "loading" ? (
                                <RowSkeleton index={0} inset={24 + row.depth * 24} />
                            ) : null}
                            {row?.kind === "failed" ? (
                                <div
                                    role="status"
                                    style={{paddingLeft: 28 + row.depth * 24}}
                                    className="flex h-full items-center text-detail text-muted-foreground"
                                >
                                    {t("entityUi.driveBrowser.couldNotLoadFiles")}
                                </div>
                            ) : null}
                        </div>
                    )
                })}
            </GlideList>
        </div>
    )
}
