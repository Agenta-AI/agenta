import {useEffect, useRef, useState, type KeyboardEvent} from "react"

import {useT} from "@agenta/i18n"
import paneCatalog from "@agenta/i18n/catalogs/ui.pane"

import {useScrollFadeEdges} from "../../foundation/hooks/useScrollFadeEdges"

import {PaneTabButton} from "./PaneTabButton"
import type {PaneTab} from "./types"

export interface PaneTabStripProps<Id extends string> {
    tabs: readonly PaneTab<Id>[]
    active: Id | null
    /** The id of the body that the strip controls. */
    panelId: string
    onActivate: (id: Id) => void
    /** Resolves once the tab is gone, or once the person kept it. */
    onClose?: (id: Id) => void | Promise<unknown>
}

/** The tabs of the bar. They scroll under a fade when they do not fit. */
export function PaneTabStrip<Id extends string>({
    tabs,
    active,
    panelId,
    onActivate,
    onClose,
}: PaneTabStripProps<Id>) {
    const t = useT(paneCatalog)
    const ref = useRef<HTMLDivElement>(null)
    useScrollFadeEdges(ref, {axis: "x"})
    const [focused, setFocused] = useState<Id | null>(null)
    const focusId = tabs.some((tab) => tab.id === focused) ? focused : (active ?? tabs[0]?.id)

    const nodeOf = (id: Id) =>
        [...(ref.current?.querySelectorAll<HTMLElement>("[data-pane-tab]") ?? [])].find(
            (node) => node.dataset.paneTab === id,
        )
    const show = (node: HTMLElement | undefined) =>
        node?.scrollIntoView?.({block: "nearest", inline: "nearest"})

    useEffect(() => {
        setFocused(active)
        const node = [
            ...(ref.current?.querySelectorAll<HTMLElement>("[data-pane-tab]") ?? []),
        ].find((each) => each.dataset.paneTab === active)
        node?.scrollIntoView?.({block: "nearest", inline: "nearest"})
    }, [active, tabs.length])

    const close = async (id: Id) => {
        await onClose?.(id)
        // The closed tab held the focus: it moves to the tab that is active now. A kept tab keeps it.
        requestAnimationFrame(() => {
            if (nodeOf(id)) return
            ref.current
                ?.querySelector<HTMLElement>("[role=tab][aria-selected=true]")
                ?.focus({preventScroll: true})
        })
    }

    const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        const from = tabs.findIndex((tab) => tab.id === focusId)
        const last = tabs.length - 1
        let to: number
        if (event.key === "ArrowRight") to = from === last ? 0 : from + 1
        else if (event.key === "ArrowLeft") to = from <= 0 ? last : from - 1
        else if (event.key === "Home") to = 0
        else if (event.key === "End") to = last
        else return
        const next = tabs[to]
        if (!next) return
        event.preventDefault()
        setFocused(next.id)
        const node = nodeOf(next.id)
        node?.focus()
        show(node)
    }

    return (
        <div
            ref={ref}
            role="tablist"
            aria-label={t("ui.pane.openTabs")}
            onKeyDown={onKeyDown}
            className="ag-scroll-fade-x flex min-w-0 items-center gap-0.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
            {tabs.map((tab) => (
                <PaneTabButton
                    key={tab.id}
                    tab={tab}
                    panelId={panelId}
                    active={tab.id === active}
                    focusable={tab.id === focusId}
                    onActivate={() => onActivate(tab.id)}
                    onClose={onClose ? () => void close(tab.id) : undefined}
                />
            ))}
        </div>
    )
}
