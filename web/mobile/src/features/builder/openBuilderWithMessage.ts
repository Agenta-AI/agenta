import {useCallback} from "react"

import {BUILDER_AGENT_SLUG} from "@agenta/entities/workflow"
import {projectIdAtom, userAtom} from "@agenta/shared/state"
import type {FileUIPart} from "ai"
import {useStore} from "jotai"
import {useRouter} from "next/router"

import {builderTabHref, builderTabKey} from "../builder-page/builderTabs"
import {stashPendingTaskAtom, takePendingTaskAtom} from "../home/pendingTask"

import {builderChatPath} from "./builderChatHref"
import {rememberBuilderChat} from "./builderChatLink"
import {builderChatLinkVersionAtom} from "./useBuilderChatList"

export interface BuilderFirstMessage {
    /** The builder chat to open; staged attachments travel when it is their staging id. */
    chatId: string
    /** What the person sees as the first message. */
    text: string
    /** What the builder reads, when it differs from `text`. */
    executionText?: string
    parts?: FileUIPart[]
    /** The agent the message is about: the pane opens on it and the Builder panel finds the chat. */
    agent?: {id: string}
}

/**
 * Opens the builder page on a builder chat whose first message waits as a pending task (design
 * D2). The builder page sends it when it mounts, as the chat screen sends a Home task. Resolves
 * false, with the task dropped, when the navigation does not happen.
 */
export const useOpenBuilderWithMessage = (base: string) => {
    const router = useRouter()
    const store = useStore()
    return useCallback(
        async ({chatId, text, executionText, parts, agent}: BuilderFirstMessage) => {
            store.set(stashPendingTaskAtom, {
                sessionId: chatId,
                task: {
                    // The builder page runs the task with its own revision; this names the builder.
                    agentId: BUILDER_AGENT_SLUG,
                    text,
                    ...(executionText !== undefined ? {executionText} : {}),
                    parts,
                },
            })
            const userId = store.get(userAtom)?.id
            const projectId = store.get(projectIdAtom)
            // A mounted Builder panel reads the links again when the version changes.
            if (
                agent &&
                userId &&
                projectId &&
                rememberBuilderChat(userId, projectId, agent.id, chatId)
            )
                store.set(builderChatLinkVersionAtom, (version) => version + 1)
            const href = builderTabHref(
                `${base}${builderChatPath(chatId)}`,
                agent ? builderTabKey({kind: "agent", id: agent.id}) : null,
            )
            // A cancelled navigation resolves false rather than throwing.
            const navigated = await router.push(href).catch(() => false)
            if (!navigated) store.set(takePendingTaskAtom, chatId)
            return navigated
        },
        [base, router, store],
    )
}
