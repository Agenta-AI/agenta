import {useCallback, useState} from "react"

import {useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import type {SidebarPage, SidebarPagesSection} from "@agenta/navigation/sidebar"
import {SteadyTooltip} from "@agenta/ui/composed"
import {DotsIcon} from "@agenta/ui/icons"

import {dragAttributes, PAGES_ZONE} from "./drag"
import {GLIDE_ROW, GlideArea} from "./GlideArea"
import {MoreMenu} from "./MoreMenu"
import {PageGroup} from "./PageGroup"
import {PageRow} from "./PageRow"
import {SidebarMenu} from "./SidebarMenu"
import {useSidebarView} from "./view"

export interface PageListProps {
    section: SidebarPagesSection
    selectedKey?: string
    onSelect?: (key: string) => void
}

const holds = (page: SidebarPage, key?: string): boolean =>
    page.key === key || Boolean(page.children?.some((child) => holds(child, key)))

/** The pages, then "More" with the ones that do not show. */
export const PageList = ({section, selectedKey, onSelect}: PageListProps) => {
    const t = useT(sidebarCatalog)
    const {collapsed, surface, short} = useSidebarView()
    const [moreOpen, setMoreOpen] = useState(false)
    const {items, arrange, title, shortLimit} = section
    const limit = short && !collapsed && shortLimit !== undefined ? shortLimit : items.length
    const shown = items.slice(0, limit)
    const rest = items.slice(limit)
    const hidden = arrange?.hidden ?? []
    const hasMore = Boolean(arrange) || rest.length > 0
    const inMore = [...rest, ...hidden].some((page) => holds(page, selectedKey))
    const onOpenChange = useCallback((open: boolean) => setMoreOpen(open), [])

    const renderPage = (page: SidebarPage) => {
        if (page.children && !collapsed) return <PageGroup page={page} selectedKey={selectedKey} />
        return <PageRow page={page} current={holds(page, selectedKey)} onSelect={onSelect} />
    }
    const more = t("sidebar.more")
    const moreRow = (
        <div
            {...GLIDE_ROW}
            className="ag-sb-row"
            data-current={inMore || undefined}
            data-open={moreOpen || undefined}
            data-drag-hide={arrange ? "false" : undefined}
        >
            <SidebarMenu
                open={moreOpen}
                onOpenChange={onOpenChange}
                title={t("sidebar.morePages")}
                alignOffset={collapsed ? undefined : -12}
                sideOffset={collapsed ? undefined : 12}
                trigger={
                    <button
                        type="button"
                        aria-label={collapsed ? more : undefined}
                        className="ag-sb-row-main text-body focus-ring"
                    >
                        <DotsIcon size={16} />
                        {collapsed ? null : (
                            <span className="ag-sb-name">
                                <span className="ag-sb-rest-text">{more}</span>
                                <span className="ag-sb-drop-text">{t("sidebar.dropToHide")}</span>
                            </span>
                        )}
                    </button>
                }
            >
                <MoreMenu
                    pages={[...rest, ...hidden]}
                    visible={items}
                    arrange={arrange}
                    selectedKey={selectedKey}
                    canPin={surface !== "phone"}
                />
            </SidebarMenu>
        </div>
    )
    return (
        <GlideArea className="ag-sb-list" role={title ? "group" : undefined} aria-label={title}>
            {title && !collapsed ? (
                <div className="flex h-[var(--sb-heading)] items-center px-4 text-meta text-muted-foreground">
                    {title}
                </div>
            ) : null}
            {items.some((page) => page.pending) ? (
                <span role="status" className="sr-only">
                    {t("sidebar.loading")}
                </span>
            ) : null}
            <div className="ag-sb-list">
                {shown.map((page) => (
                    <div
                        key={page.key}
                        {...(arrange && !collapsed
                            ? dragAttributes({zone: PAGES_ZONE, id: page.key, kind: "row"})
                            : undefined)}
                    >
                        {renderPage(page)}
                    </div>
                ))}
            </div>
            {hasMore ? (
                <SteadyTooltip title={collapsed && !moreOpen ? more : undefined} side="right">
                    {moreRow}
                </SteadyTooltip>
            ) : null}
        </GlideArea>
    )
}
