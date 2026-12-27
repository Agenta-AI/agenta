import type {ReactNode} from "react"

import {useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import {cn} from "@agenta/ui/ui"
import {CaretLeftIcon, SidebarSimpleIcon, XIcon} from "@phosphor-icons/react"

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
                "flex h-12 shrink-0 items-center",
                collapsed ? "pl-3" : "ag-sb-header gap-1 pl-2 pr-2.5",
            )}
        >
            {collapsed ? null : <div className="min-w-0 flex-1">{children}</div>}
            {onDismiss ? (
                <SidebarIconButton label={t("sidebar.close")} onClick={onDismiss}>
                    <XIcon />
                </SidebarIconButton>
            ) : (
                // One button in both widths, so a press keeps the focus.
                <SidebarIconButton
                    label={t(collapsed ? "sidebar.open" : "sidebar.collapse")}
                    side={collapsed ? "right" : "bottom"}
                    onClick={onToggle}
                >
                    <SidebarSimpleIcon className={collapsed ? "size-4!" : undefined} />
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
