import type {MutableRefObject} from "react"

import type {RichChatInputHandle} from "@agenta/editor/rich-chat-input"
import {useT} from "@agenta/i18n"
import automationsEditorCatalog from "@agenta/i18n/catalogs/automations.editor"
import {EmptyBlock} from "@agenta/ui/composed"
import {Warning} from "@phosphor-icons/react"
import dynamic from "next/dynamic"

import {conversationKey} from "../chat/conversationKey"
import {ConversationRoleContext} from "../chat/conversationRole"
import {LiveConversation} from "../chat/LiveConversation"
import {ChatLoading} from "../chat/states/ChatStates"
import {useAgentEntity} from "../chat/useAgentEntity"
import {useLivenessPoll} from "../sessions/useLivenessPoll"

// The catalog opens from an atom, and the agent's connect widget opens it from this transcript;
// without this mount a Connect request parks the turn on a drawer that never appears.
const CatalogDrawer = dynamic(
    () => import("@agenta/entity-ui/gatewayTool").then((m) => m.CatalogDrawer),
    {ssr: false},
)

/**
 * Split out from the pane so the hooks below only run for a run that HAS a session; a delivery
 * with no transcript never enters this component (see `runSessionId`).
 */
export const AutomationRunConversation = ({
    sessionId,
    projectId,
    workspaceId,
    agentId,
    withComposer = false,
    inputRef,
}: {
    sessionId: string
    projectId: string
    workspaceId: string
    /** The automation's bound agent — the run's own session may have no turns to name one. */
    agentId: string | null
    /** The builder page's pane session takes replies; an automation's run is read only (F05). */
    withComposer?: boolean
    /** The composer's handle, for a host that focuses it. */
    inputRef?: MutableRefObject<RichChatInputHandle | null>
}) => {
    const t = useT(automationsEditorCatalog)
    const {
        entityId,
        agentId: resolvedAgentId,
        resolving,
    } = useAgentEntity(sessionId, projectId, agentId)
    // The same five liveness facts the chat screen threads in, off the same project poll — a
    // run that is still going streams here exactly as it does in the session list.
    const liveness = useLivenessPoll(projectId)
    const liveStream = liveness.data?.find((stream) => stream.session_id === sessionId)
    const running = Boolean(liveStream?.flags?.is_running)
    const sharedReader = Boolean(liveStream?.capabilities?.shared_reader)

    if (!entityId) {
        return resolving ? (
            <ChatLoading />
        ) : (
            <EmptyBlock
                icon={<Warning />}
                title={t("automations.editor.conversationUnavailable")}
                description={t("automations.editor.conversationUnavailableBody")}
            />
        )
    }

    return (
        // "embedded": a run's conversation sits beside the page's own (the session in the
        // panel's host), so a key press with the focus in neither answers only the page's card.
        <ConversationRoleContext.Provider value="embedded">
            <LiveConversation
                // Per session — the pane swaps transcripts as runs are picked, and the engine's
                // per-session state must not survive that swap.
                key={conversationKey({sessionId, revisionId: entityId})}
                parentOwnsShell
                entityId={entityId}
                sessionId={sessionId}
                projectId={projectId}
                workspaceId={workspaceId}
                agentId={resolvedAgentId}
                hideComposer={!withComposer}
                inputRef={inputRef}
                running={running}
                stopStateLoading={liveness.isLoading}
                sessionTurnId={liveStream?.turn_id}
                stoppingTurnId={liveStream?.stopping_turn_id}
                sharedReader={sharedReader}
            />
            <CatalogDrawer />
        </ConversationRoleContext.Provider>
    )
}
