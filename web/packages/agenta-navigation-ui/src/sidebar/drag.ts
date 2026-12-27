import {useEffect, useRef, useState} from "react"

import {useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import type {SidebarDragItem} from "@agenta/navigation/sidebar"

/** The zone of the pages, which one drop can also hide or show. */
export const PAGES_ZONE = "pages"

export interface SidebarDropHandlers {
    /** The zone's ids in their new order; a page from "More" is among them. */
    order: (zone: string, ids: string[]) => void
    hide: (id: string) => void
}

/** Makes a box movable. */
export const dragAttributes = (item?: SidebarDragItem) =>
    item && {"data-drag-zone": item.zone, "data-drag-id": item.id, "data-drag-kind": item.kind}

const loadEngine = () => import("./dragEngine")

/** Drag with a mouse and Alt with the arrow keys, for every movable row. Returns what to announce. */
export const useSidebarDrag = (box: HTMLElement | null, handlers: SidebarDropHandlers) => {
    const t = useT(sidebarCatalog)
    const [moved, setMoved] = useState("")
    const latest = useRef({handlers, t})
    useEffect(() => {
        latest.current = {handlers, t}
    })
    useEffect(() => {
        if (!box) return
        const onPress = (event: PointerEvent) => {
            // The docked sidebar is out of sight on a narrow window, where the drawer has its own.
            if (!box.getClientRects().length) return
            const target = event.target instanceof Element ? event.target : null
            const row = target?.closest<HTMLElement>("[data-drag-id]")
            // A page in "More" is in a menu, outside this box.
            if (!row || !(box.contains(row) || row.dataset.dragKind === "hidden")) return
            void loadEngine().then(({pressRow}) => pressRow(event, box, latest.current.handlers))
        }
        const onKey = (event: KeyboardEvent) => {
            const step = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : null
            const target = event.target instanceof Element ? event.target : null
            if (!event.altKey || !step || !target?.closest("[data-drag-id]")) return
            event.preventDefault()
            void loadEngine().then(({moveRow}) => {
                const place = moveRow(target, step, box, latest.current.handlers)
                if (place) setMoved(latest.current.t("sidebar.moved", place))
            })
        }
        document.addEventListener("pointerdown", onPress)
        box.addEventListener("keydown", onKey)
        return () => {
            document.removeEventListener("pointerdown", onPress)
            box.removeEventListener("keydown", onKey)
        }
    }, [box])
    return moved
}
