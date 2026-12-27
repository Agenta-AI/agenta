import {useCallback, useState} from "react"

import {useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import {
    AgentSwitchList,
    MenuItem,
    MenuPanel,
    MenuSeparator,
    SidebarIconButton,
    SidebarMenu,
} from "@agenta/navigation-ui/sidebar"
import {PlusIcon, RobotIcon} from "@phosphor-icons/react"

import {useNewAgentAction} from "../agents/useNewAgentAction"
import {startBlankSession} from "../chat/useStartBlankSession"

import {useAgentSwitch} from "./useAgentSwitch"

/** The last row of every menu of agents. */
export const NewAgentItem = ({projectURL}: {projectURL: string}) => {
    const t = useT(sidebarCatalog)
    const {create} = useNewAgentAction(projectURL)
    return (
        <MenuItem icon={<PlusIcon size={16} />} label={t("sidebar.newAgent")} onSelect={create} />
    )
}

/** The agents, each of which starts a session, then the way to make a new one. */
export const AgentsPanel = ({projectURL}: {projectURL: string}) => {
    const t = useT(sidebarCatalog)
    const state = useAgentSwitch(
        useCallback(
            (id: string) => ({onSelect: () => startBlankSession(projectURL, id)}),
            [projectURL],
        ),
    )
    return (
        <MenuPanel label={t("sidebar.page.agents")}>
            <AgentSwitchList state={state} icon={<RobotIcon size={16} />} />
            <MenuSeparator />
            <NewAgentItem projectURL={projectURL} />
        </MenuPanel>
    )
}

/** "+" on the Agents row: start with an agent, or make one, without leaving the page. */
export const NewAgentMenu = ({projectURL}: {projectURL: string}) => {
    const t = useT(sidebarCatalog)
    const [open, setOpen] = useState(false)
    return (
        <SidebarMenu
            open={open}
            onOpenChange={setOpen}
            title={t("sidebar.page.agents")}
            className="w-80"
            trigger={
                <SidebarIconButton label={t("sidebar.newAgent")}>
                    <PlusIcon />
                </SidebarIconButton>
            }
        >
            <AgentsPanel projectURL={projectURL} />
        </SidebarMenu>
    )
}
