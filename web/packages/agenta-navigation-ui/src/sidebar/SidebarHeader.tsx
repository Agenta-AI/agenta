import type {ReactNode} from "react"

import {useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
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
    const {collapsed, surface, onDismiss} = useSidebarView()
    if (collapsed)
        return (
            <div className="flex h-12 shrink-0 items-center justify-center">
                <SidebarIconButton
                    label={t("sidebar.open")}
                    side="right"
                    onClick={onToggle}
                    className="h-7 w-8"
                >
                    <SidebarSimpleIcon className="size-4!" />
                </SidebarIconButton>
            </div>
        )
    return (
        <div className="flex h-12 shrink-0 items-center gap-1 pl-2 pr-2.5">
            <div className="min-w-0 flex-1">{children}</div>
            {onDismiss ? (
                <SidebarIconButton label={t("sidebar.close")} onClick={onDismiss}>
                    {surface === "phone" ? <XIcon /> : <SidebarSimpleIcon />}
                </SidebarIconButton>
            ) : (
                <SidebarIconButton label={t("sidebar.collapse")} side="bottom" onClick={onToggle}>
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
    <div {...GLIDE_ROW} className="ag-sb-row !mx-0 rounded-md hover:bg-accent">
        <RowLink link={link} onClick={onClick}>
            <CaretLeftIcon size={16} />
            <span className="ag-sb-name">{label}</span>
        </RowLink>
    </div>
)
