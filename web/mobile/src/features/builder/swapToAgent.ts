import {sessionFilesPaneOpenAtomFamily} from "@agenta/entity-ui/drive"
import type {useStore} from "jotai"
import Router from "next/router"

import {agentPanelStateAtomFamily, panelStateKey} from "../agent-layout/agentPanelState"
import {startBlankSession} from "../chat/useStartBlankSession"

import {rememberBuilderChat} from "./builderChatLink"
import {setLastShownChat} from "./lastShownChat"

type Store = ReturnType<typeof useStore>

export interface ChatBesideAgent {
    store: Store
    userId: string
    projectId: string
    agentId: string
    /** The builder chat the Builder panel shows on the agent's pages. */
    chatId: string
}

/**
 * The agent's pages open the Builder panel on this chat: the panel state opens on Builder, the
 * chat is the panel's last shown chat for that agent and is linked to the agent (design D10).
 */
export const keepChatBesideAgent = ({
    store,
    userId,
    projectId,
    agentId,
    chatId,
}: ChatBesideAgent) => {
    store.set(agentPanelStateAtomFamily(panelStateKey(userId, projectId)), {content: "builder"})
    // An open Files pane of the agent would take the panel's place (`AgentLayoutBody`).
    store.set(sessionFilesPaneOpenAtomFamily(agentId), false)
    setLastShownChat(userId, projectId, agentId, chatId)
    rememberBuilderChat(userId, projectId, agentId, chatId)
}

/**
 * "Swap with the chat": a new empty session of the agent in this tab, with the Builder panel open
 * on the same builder chat. `confirm` asks an open form with edits first; false keeps the page.
 */
export const swapToAgent = async ({
    workspaceId,
    confirm,
    ...chat
}: ChatBesideAgent & {workspaceId: string; confirm?: () => Promise<boolean>}) => {
    if (confirm && !(await confirm())) return
    keepChatBesideAgent(chat)
    startBlankSession(`/w/${workspaceId}/p/${chat.projectId}`, chat.agentId)
}

/** Opens an in-app path in a new browser tab, under the app's base path; this page does not change. */
export const openInNewTab = (path: string) => {
    window.open(`${Router.router?.basePath ?? ""}${path}`, "_blank", "noopener")
}
