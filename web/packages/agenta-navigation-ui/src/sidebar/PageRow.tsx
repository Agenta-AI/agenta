import type {MouseEvent} from "react"

import type {SidebarPage} from "@agenta/navigation/sidebar"
import {SimpleTooltip} from "@agenta/ui/composed"
import {cn, SkeletonBlock} from "@agenta/ui/ui"

import {HoverFlyout} from "../HoverFlyout"

import {GLIDE_ROW} from "./GlideArea"
import {RowLink} from "./RowLink"
import {MENU_CLASS, MenuHost} from "./SidebarMenu"
import {useSidebarView} from "./view"

export interface PageRowProps {
    page: SidebarPage
    current: boolean
    /** Settings picks a tab in place of a page change. */
    onSelect?: (key: string) => void
    /** Under a group heading: no icon, and the name stays in line with the other names. */
    nested?: boolean
}

/** One page: its icon, its name and its controls. On the icon rail, the icon with a tooltip. */
export const PageRow = ({page, current, onSelect, nested = false}: PageRowProps) => {
    const {collapsed, surface} = useSidebarView()
    const action = surface === "phone" ? undefined : page.action
    if (page.pending)
        return (
            <div className="ag-sb-row pointer-events-none flex items-center gap-[var(--sb-icon-gap)] px-[var(--sb-pad)]">
                <SkeletonBlock active className="size-[var(--sb-icon)] shrink-0" />
                {collapsed ? null : (
                    <SkeletonBlock active className="h-3 w-auto overflow-hidden">
                        <span className="invisible text-body">{page.title}</span>
                    </SkeletonBlock>
                )}
            </div>
        )
    const pick = onSelect
        ? (event: MouseEvent) => {
              event.preventDefault()
              onSelect(page.key)
          }
        : page.onClick
    const link = (
        <RowLink
            link={page.link}
            prefetch={page.prefetch}
            onClick={pick}
            current={current}
            label={collapsed ? page.title : undefined}
        >
            {nested ? <span className="size-[var(--sb-icon)] shrink-0" /> : page.icon}
            {collapsed ? null : <span className="ag-sb-name">{page.title}</span>}
        </RowLink>
    )
    const row = (open = false) => (
        <div
            {...GLIDE_ROW}
            className="ag-sb-row"
            data-current={current || undefined}
            data-button={page.button || undefined}
            data-danger={page.danger || undefined}
            data-open={open || undefined}
        >
            {link}
            {collapsed || !(page.suffix || action || page.trailing) ? null : (
                <span className="ag-sb-end">
                    {page.suffix}
                    {action ? <span className="ag-sb-reveal flex">{action}</span> : null}
                    {page.trailing}
                </span>
            )}
        </div>
    )
    if (!collapsed) return row()
    if (page.flyout)
        return (
            <HoverFlyout
                pressOpens={!page.link}
                className={cn(MENU_CLASS, page.flyout.className)}
                content={(close) => (
                    <MenuHost close={close} hovered>
                        {page.flyout?.content}
                    </MenuHost>
                )}
            >
                {row}
            </HoverFlyout>
        )
    return (
        <SimpleTooltip title={page.title} side="right">
            {row()}
        </SimpleTooltip>
    )
}
