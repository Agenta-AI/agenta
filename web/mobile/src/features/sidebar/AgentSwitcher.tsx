import {useCallback, useState, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import {
    AgentSwitchList,
    MenuPanel,
    MenuSeparator,
    SidebarIconButton,
    SidebarMenu,
    TriggerRow,
    useSidebarView,
} from "@agenta/navigation-ui/sidebar"
import {RobotIcon} from "@phosphor-icons/react"

import {NewAgentItem} from "./NewAgentMenu"
import type {SidebarPlace} from "./place"
import {useAgentSwitch} from "./useAgentSwitch"
import {useSwitchAgent} from "./useSwitchAgent"

/** The name of the open agent, or of the builder, over its pages. A press opens the agents. */
export const AgentSwitcher = ({
    place,
    name,
    icon,
    agentId = null,
}: {
    place: SidebarPlace
    name: string
    icon: ReactNode
    agentId?: string | null
}) => {
    const t = useT(sidebarCatalog)
    const {collapsed} = useSidebarView()
    const [open, setOpen] = useState(false)
    const switchAgent = useSwitchAgent(place)
    const state = useAgentSwitch(
        useCallback(
            (id: string) => ({
                current: id === agentId,
                onSelect: () => void (id === agentId ? undefined : switchAgent(id)),
            }),
            [agentId, switchAgent],
        ),
    )
    return (
        <SidebarMenu
            open={open}
            onOpenChange={setOpen}
            title={t("sidebar.page.agents")}
            side={collapsed ? "right" : "bottom"}
            trigger={
                collapsed ? (
                    <SidebarIconButton label={name} side="right" className="ag-sb-rail-button">
                        {icon}
                    </SidebarIconButton>
                ) : (
                    <TriggerRow
                        icon={icon}
                        name={name}
                        arrow="always"
                        aria-label={`${name}, ${t("sidebar.switchAgent")}`}
                    />
                )
            }
        >
            <MenuPanel label={t("sidebar.switchAgent")}>
                <AgentSwitchList state={state} icon={<RobotIcon size={16} />} />
                <MenuSeparator />
                <NewAgentItem projectURL={place.projectURL} />
            </MenuPanel>
        </SidebarMenu>
    )
}
