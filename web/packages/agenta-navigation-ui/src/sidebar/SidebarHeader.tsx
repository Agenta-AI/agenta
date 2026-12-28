import {useContext, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import {CaretLeftIcon} from "@agenta/ui/icons"
import {cn} from "@agenta/ui/ui"
import {SidebarSimpleIcon, XIcon} from "@phosphor-icons/react"
import Link from "next/link"

import {GLIDE_ROW} from "./GlideArea"
import {isModifiedClick, RowLink} from "./RowLink"
import {SidebarIconButton} from "./SidebarIconButton"
import {HeaderToolsContext, useSidebarView} from "./view"

/** The first 48px, 28px in the inset layout: the project or the way back, then the button that puts the sidebar away. */
export const SidebarHeader = ({
    children,
    onToggle,
}: {
    children: ReactNode
    onToggle: () => void
}) => {
    const t = useT(sidebarCatalog)
    const {collapsed, surface, onDismiss} = useSidebarView()
    const tools = useContext(HeaderToolsContext)
    if (surface === "phone")
        return (
            <div className="ag-sb-header flex shrink-0 items-center">
                <div className="flex min-w-0 flex-1 items-center">{children}</div>
                {tools}
                <button type="button" className="sr-only" onClick={onDismiss}>
                    {t("sidebar.close")}
                </button>
            </div>
        )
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

/** The way out of an agent, the builder or Settings: it names the page it goes to. On a phone, an icon. */
export const BackLink = ({
    label,
    link,
    onClick,
}: {
    label: string
    link: string
    onClick?: () => void
}) => {
    const {surface} = useSidebarView()
    if (surface === "phone")
        return (
            <SidebarIconButton label={label} className="ag-sb-back-button" asChild>
                <Link
                    href={link}
                    onClick={(event) => {
                        if (!isModifiedClick(event)) onClick?.()
                    }}
                >
                    <CaretLeftIcon />
                </Link>
            </SidebarIconButton>
        )
    return (
        <div {...GLIDE_ROW} className="ag-sb-row ag-sb-back hover:bg-accent">
            <RowLink link={link} onClick={onClick}>
                <CaretLeftIcon size={16} />
                <span className="ag-sb-name">{label}</span>
            </RowLink>
        </div>
    )
}
