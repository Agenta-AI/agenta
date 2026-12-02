import {sessionFilesPaneOpenAtomFamily} from "@agenta/entity-ui/drive"
import type {useStore} from "jotai"
import Router from "next/router"

import {agentPanelStateAtomFamily, panelStateKey} from "../agent-layout/agentPanelState"
import {agentEntryHref} from "../agents/agentEntry"
import {startBlankSession} from "../chat/useStartBlankSession"

import {rememberBuilderChat} from "./builderChatLink"
import {withBuilderChat} from "./builderChatParam"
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
export const keepChatBesideAgent = (chat: ChatBesideAgent) => {
    openPanelOnBuilder(chat)
    setLastShownChat(chat.userId, chat.projectId, chat.agentId, chat.chatId)
}

/** The stored part, which another browser tab reads too: the panel opens on Builder. */
const openPanelOnBuilder = ({store, userId, projectId, agentId, chatId}: ChatBesideAgent) => {
    store.set(agentPanelStateAtomFamily(panelStateKey(userId, projectId)), {content: "builder"})
    // An open Files pane of the agent would take the panel's place (`AgentLayoutBody`).
    store.set(sessionFilesPaneOpenAtomFamily(agentId), false)
    rememberBuilderChat(userId, projectId, agentId, chatId)
}

/**
 * "Open <agent> in a new tab": the agent's page in a new browser tab, with the Builder panel open
 * on the same builder chat. The link names the chat (`builderChat`): the new tab has no chat in
 * memory. This page does not change.
 */
export const openAgentInNewTab = ({
    workspaceId,
    ...chat
}: ChatBesideAgent & {workspaceId: string}) => {
    openPanelOnBuilder(chat)
    openInNewTab(
        withBuilderChat(
            agentEntryHref(`/w/${workspaceId}/p/${chat.projectId}`, chat.agentId),
            chat.chatId,
        ),
    )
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
