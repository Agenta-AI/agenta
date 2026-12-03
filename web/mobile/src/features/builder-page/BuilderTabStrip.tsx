import {useEffect, useRef, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import {useScrollFadeEdges} from "@agenta/ui/hooks"

import {BuilderTabButton} from "./BuilderTabButton"
import {builderTabKey, type BuilderTab} from "./builderTabs"

/** The label a tab shows: its name, else the agent list's name, else the kind. */
type TabLabel = (tab: BuilderTab) => string

/**
 * The strip of builder tabs at the top of the pane (B03): one tab per item open in this chat.
 * Tabs that do not fit scroll sideways under a fade; the active tab scrolls into view.
 */
export const BuilderTabStrip = ({
    tabs,
    active,
    label,
    onActivate,
    onClose,
    add,
}: {
    tabs: BuilderTab[]
    active: string | null
    label: TabLabel
    onActivate: (key: string) => void
    /** Resolves once the tab is closed (the page may ask first). */
    onClose: (key: string) => void | Promise<void>
    /** The "+" menu at the end of the strip; none while the pane home is shown. */
    add?: ReactNode
}) => {
    const t = useT(builderPageCatalog)
    const tablistRef = useRef<HTMLDivElement>(null)
    useScrollFadeEdges(tablistRef, {axis: "x"})
    const keys = tabs.map(builderTabKey)

    useEffect(() => {
        if (!active) return
        tablistRef.current
            ?.querySelector<HTMLElement>(`[data-tab-key="${CSS.escape(active)}"]`)
            ?.scrollIntoView({block: "nearest", inline: "nearest"})
    }, [active, tabs.length])

    // The closed tab held the focus: it moves to the tab that is active now.
    const closeAndRefocus = async (key: string) => {
        await onClose(key)
        requestAnimationFrame(() =>
            tablistRef.current
                ?.querySelector<HTMLElement>("[role=tab][aria-selected=true]")
                ?.focus(),
        )
    }

    return (
        <div data-tab-strip="" className="flex min-w-0 flex-1 items-center gap-2">
            <div
                ref={tablistRef}
                role="tablist"
                aria-label={t("builder.page.openItems")}
                className="ag-scroll-fade-x flex min-w-0 items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                onKeyDown={(event) => {
                    // Arrow keys move the focus between the tabs; Enter or Space opens one.
                    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0
                    if (!step) return
                    event.preventDefault()
                    const focused = (event.target as HTMLElement).closest<HTMLElement>(
                        "[data-tab-key]",
                    )?.dataset.tabKey
                    const index = Math.max(0, keys.indexOf(focused ?? ""))
                    const next = keys[(index + step + keys.length) % keys.length]
                    const node = event.currentTarget.querySelector<HTMLElement>(
                        `[data-tab-key="${CSS.escape(next)}"]`,
                    )
                    node?.focus()
                    node?.scrollIntoView({block: "nearest", inline: "nearest"})
                }}
            >
                {tabs.map((tab) => {
                    const key = builderTabKey(tab)
                    return (
                        <BuilderTabButton
                            key={key}
                            tab={tab}
                            label={label(tab)}
                            active={key === active}
                            onActivate={() => onActivate(key)}
                            onClose={() => void closeAndRefocus(key)}
                        />
                    )
                })}
            </div>
            {add}
        </div>
    )
}
