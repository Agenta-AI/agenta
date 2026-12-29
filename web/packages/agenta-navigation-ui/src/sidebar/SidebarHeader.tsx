import type {ReactNode} from "react"

import {useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import {CaretLeftIcon} from "@agenta/ui/icons"
import {cn} from "@agenta/ui/ui"
import {SidebarSimpleIcon, XIcon} from "@phosphor-icons/react"

import {GLIDE_ROW} from "./GlideArea"
import {RowLink} from "./RowLink"
import {SidebarIconButton} from "./SidebarIconButton"
import {useSidebarView} from "./view"

/** The first 48px: the project or the way back, then the button that puts the sidebar away. */
export const SidebarHeader = ({
    children,
    onToggle,
}: {
    children: ReactNode
    onToggle: () => void
}) => {
    const t = useT(sidebarCatalog)
    const {collapsed, onDismiss} = useSidebarView()
    return (
        <div
            className={cn(
                "ag-sb-header flex h-12 shrink-0 items-center",
                !collapsed && "gap-1 px-2",
            )}
        >
            {collapsed ? null : <div className="min-w-0 flex-1">{children}</div>}
            {onDismiss ? (
                <SidebarIconButton
                    label={t("sidebar.close")}
                    className="ag-sb-header-button"
                    onClick={onDismiss}
                >
                    <XIcon />
                </SidebarIconButton>
            ) : (
                // One button in both widths, so a press keeps the focus.
                <SidebarIconButton
                    label={t(collapsed ? "sidebar.open" : "sidebar.collapse")}
                    side={collapsed ? "right" : "bottom"}
                    className={collapsed ? "ag-sb-rail-button" : "ag-sb-header-button"}
                    onClick={onToggle}
                >
                    <SidebarSimpleIcon />
                </SidebarIconButton>
            )}
        </div>
    )
}

/** The way out of an agent, the builder or Settings: it names the page it goes to. */
export const BackLink = ({
    label,
    link,
    onClick,
}: {
    label: string
    link: string
    onClick?: () => void
}) => (
    <div {...GLIDE_ROW} className="ag-sb-row ag-sb-back hover:bg-accent">
        <RowLink link={link} onClick={onClick}>
            <CaretLeftIcon size={16} />
            <span className="ag-sb-name">{label}</span>
        </RowLink>
    </div>
)
