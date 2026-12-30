import type {ReactNode} from "react"

import {BackLink, PageRow, SidebarHeader, useSidebarView} from "@agenta/navigation-ui/sidebar"
import {cn} from "@agenta/ui/ui"
import {ArrowLeftIcon} from "@phosphor-icons/react"

import {useToggleSidebar} from "./useToggleSidebar"

/** The top of a sidebar inside the app: the way back, then the name of what is open. */
export const InnerHeader = ({
    back,
    title,
    children,
}: {
    back: {label: string; link: string; onClick?: () => void}
    /** What is open, where a phone's header has no name row to show it. */
    title?: string
    /** The name row, on a phone beside the way back. Settings has none. */
    children?: ReactNode
}) => {
    const {collapsed, surface} = useSidebarView()
    const onToggle = useToggleSidebar()
    if (surface === "phone")
        return (
            <SidebarHeader onToggle={onToggle}>
                <BackLink {...back} />
                {children ?? <span className="ag-sb-header-title truncate">{title}</span>}
            </SidebarHeader>
        )
    if (collapsed)
        return (
            <>
                <SidebarHeader onToggle={onToggle}>{null}</SidebarHeader>
                <div
                    className={cn(
                        "ag-sb-list ag-sb-rail-top shrink-0",
                        children ? "pb-2" : "pb-2.5",
                    )}
                >
                    <PageRow
                        page={{
                            key: "back",
                            title: back.label,
                            icon: <ArrowLeftIcon size={16} />,
                            link: back.link,
                            onClick: back.onClick,
                        }}
                        current={false}
                    />
                    {children}
                </div>
            </>
        )
    return (
        <>
            <SidebarHeader onToggle={onToggle}>
                <BackLink {...back} />
            </SidebarHeader>
            {children ? <div className="shrink-0 px-2 pb-1.5">{children}</div> : null}
        </>
    )
}
