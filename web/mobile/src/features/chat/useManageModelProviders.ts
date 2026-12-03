import {useCallback, useContext, useState} from "react"

import {AgentPanelContext} from "../agent-layout/agentPanelContext"
import {useBuilderPane} from "../builder-page/builderPaneContext"
import type {BuilderSettingsSection} from "../builder-page/SettingsTabRoot"

import {useIsBuilderChat} from "./builderChat"
import {useOpenModelSetup} from "./useOpenModelSetup"

/**
 * "Manage model providers" under the composer's model list, and Set up on the model banner: the
 * pane's Model view where this chat's agent has a Configuration pane, the pane's Settings tab on
 * the builder page (Set up goes on to "Add a provider"), else the providers drawer.
 * Only the pane reads the Model request, so nothing is left set where no pane takes it.
 */
export const useManageModelProviders = () => {
    const builderChat = useIsBuilderChat()
    const panel = useContext(AgentPanelContext)
    const openModelSetup = useOpenModelSetup()
    const builderPane = useBuilderPane()
    const paneTakesModel = !builderChat && Boolean(panel?.available.configuration)
    const [drawerOpen, setDrawerOpen] = useState(false)
    const go = useCallback(
        (section: BuilderSettingsSection) => {
            if (paneTakesModel) openModelSetup()
            else if (builderChat && builderPane) builderPane.openModelProviders(section)
            else setDrawerOpen(true)
        },
        [builderChat, builderPane, openModelSetup, paneTakesModel],
    )
    const open = useCallback(() => go("modelProviders"), [go])
    const setUp = useCallback(() => go("addProvider"), [go])
    const closeDrawer = useCallback(() => setDrawerOpen(false), [])
    return {open, setUp, drawerOpen, closeDrawer}
}
