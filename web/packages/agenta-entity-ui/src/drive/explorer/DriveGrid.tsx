import {
    type KeyboardEvent,
    useCallback,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
} from "react"

import type {DriveTreeNode, SessionDriveData} from "@agenta/entities/drive"
import {cn, GlideList} from "@agenta/ui/ui"
import {useVirtualizer} from "@tanstack/react-virtual"

import {DriveDraftTile, DriveTile} from "./DriveTile"
import {useDriveView} from "./driveView"
import {GRID_COLUMNS, GRID_GAP, TILE_PROGRESS_HEIGHT, tileHeight} from "./tileMetrics"
import {ENTRY_GLIDE, useEntryGlide} from "./useEntryGlide"
import {useEntryKeys} from "./useEntryKeys"
import {usePinnedRow} from "./usePinnedRow"

/** `duration-base`: tiles glide to new places when the column count changes. */
const GLIDE_MS = 200
const DRAFT = "draft"

const useWidth = () => {
    const ref = useRef<HTMLDivElement>(null)
    const [width, setWidth] = useState(0)
    useLayoutEffect(() => {
        const element = ref.current
        if (!element) return
        setWidth(element.clientWidth)
        const observer = new ResizeObserver(() => setWidth(element.clientWidth))
        observer.observe(element)
        return () => observer.disconnect()
    }, [])
    return {ref, width}
}

/** True for one glide after `columns` changed. */
const useColumnGlide = (columns: number): boolean => {
    const [last, setLast] = useState(columns)
    const [gliding, setGliding] = useState(false)
    if (last !== columns) {
        setLast(columns)
        setGliding(true)
    }
    useEffect(() => {
        if (!gliding) return
        const timer = setTimeout(() => setGliding(false), GLIDE_MS)
        return () => clearTimeout(timer)
    }, [gliding, columns])
    return gliding
}

/** The folder as tiles: 3 across, 4 at full page; virtual by row, one Tab stop. */
export function DriveGrid({
    label,
    nodes,
    drive,
}: {
    label: string
    nodes: readonly DriveTreeNode[]
    drive: Pick<SessionDriveData, "resolveMount">
}) {
    const view = useDriveView()
    const scroller = useRef<HTMLDivElement>(null)
    const {ref: list, width} = useWidth()
    const columns = view.page ? GRID_COLUMNS.page : GRID_COLUMNS.pane
    const gliding = useColumnGlide(columns)
    const draft = view.naming?.kind === "new" ? view.naming : null
    const first = draft ? 1 : 0
    const count = nodes.length + first
    const tileWidth = (width - (columns - 1) * GRID_GAP) / columns

    // A line with a progress bar is taller.
    const uploading = (row: number) =>
        nodes
            .slice(Math.max(0, row * columns - first), (row + 1) * columns - first)
            .some((node) => view.uploadOf(node.path)?.state.kind === "uploading")
    const tall = Array.from({length: Math.min(8, Math.ceil(count / columns))}, (_, row) =>
        uploading(row),
    ).join()
    const pinned = usePinnedRow()
    const virtual = useVirtualizer({
        count: Math.ceil(count / columns),
        getScrollElement: () => scroller.current,
        estimateSize: (row) => tileHeight(view.touch) + (uploading(row) ? TILE_PROGRESS_HEIGHT : 0),
        gap: GRID_GAP,
        overscan: 3,
        rangeExtractor: pinned.rangeExtractor,
    })
    useEffect(() => virtual.measure(), [virtual, tall, columns, view.touch])

    const paths = useMemo(() => nodes.map((node) => node.path), [nodes])
    const {gliding: moving, added} = useEntryGlide(
        useMemo(() => [...(draft ? [DRAFT] : []), ...paths], [draft, paths]),
        view.searching,
    )
    const scrollTo = useCallback(
        (index: number) => virtual.scrollToIndex(Math.floor((index + first) / columns)),
        [virtual, columns, first],
    )
    const keys = useEntryKeys({
        root: scroller,
        paths,
        columns,
        selected: view.selected,
        drafting: draft !== null,
        scrollTo,
    })
    const currentAt = paths.indexOf(keys.current ?? "")
    pinned.row.current = currentAt < 0 ? -1 : Math.floor((currentAt + first) / columns)
    const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        if (!event.defaultPrevented) keys.move(event)
    }
    return (
        <div
            ref={scroller}
            className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-4 py-3"
            onKeyDown={onKeyDown}
        >
            <div ref={list}>
                <GlideList
                    role="grid"
                    aria-label={label}
                    aria-rowcount={nodes.length}
                    ownSelected
                    data-variant="flat"
                    className="relative w-full"
                    style={{height: virtual.getTotalSize()}}
                    onFocus={keys.onFocus}
                >
                    {width > 0
                        ? virtual.getVirtualItems().flatMap((row) =>
                              Array.from({length: columns}, (_, column) => {
                                  const at = row.index * columns + column - first
                                  const node = nodes[at]
                                  if (!node && !(draft && at === -1)) return null
                                  return (
                                      <div
                                          key={node?.path ?? DRAFT}
                                          role="presentation"
                                          className={cn(
                                              "absolute has-[[data-slot=input]]:z-10",
                                              moving && ENTRY_GLIDE,
                                              added.has(node?.path ?? DRAFT) && "ag-pane-swap",
                                              gliding &&
                                                  "transition-[left,top,width] duration-[var(--duration-base)] ease-[var(--ease-out)] motion-reduce:transition-none",
                                          )}
                                          style={{
                                              top: row.start,
                                              left: column * (tileWidth + GRID_GAP),
                                              width: tileWidth,
                                              height: row.size,
                                          }}
                                      >
                                          {node ? (
                                              <DriveTile
                                                  node={node}
                                                  drive={drive}
                                                  width={tileWidth}
                                                  tabbable={keys.current === node.path}
                                              />
                                          ) : draft ? (
                                              <DriveDraftTile
                                                  item={draft.item}
                                                  field={draft.field}
                                              />
                                          ) : null}
                                      </div>
                                  )
                              }),
                          )
                        : null}
                </GlideList>
            </div>
        </div>
    )
}
