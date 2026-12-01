import {useCallback, useRef, useState} from "react"

import type {RichChatInputHandle} from "@agenta/editor/rich-chat-input"
import {DriveSessionProvider} from "@agenta/entity-ui/drive"
import {useT} from "@agenta/i18n"
import builderContextCatalog from "@agenta/i18n/catalogs/builder.context"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import {SimpleTooltip} from "@agenta/ui/composed"
import {Button} from "@agenta/ui/ui"
import {X} from "@phosphor-icons/react"
import type {UIMessage} from "ai"
import {useSetAtom, useStore} from "jotai"
import {useRouter} from "next/router"

import {cn} from "@/lib/utils"

import {rememberBuilderChat} from "../builder/builderChatLink"
import {BuilderChatNameContext} from "../builder/builderChatName"
import {chipClass} from "../builder/chipText"
import {withContextLine, type PageContext} from "../builder/pageContext"
import {sentContextDivider} from "../builder/SentContextDivider"
import {builderChatLinkVersionAtom} from "../builder/useBuilderChatList"
import {BuilderChatContext} from "../chat/builderChat"
import {ConversationRoleContext} from "../chat/conversationRole"
import {LiveConversation} from "../chat/LiveConversation"
import {isPrivateToViewer} from "../chat/privateSession"
import {useSessionHeader} from "../chat/useSessionHeader"
import {viewFormDirtyAtom} from "../chat/viewFormDirty"
import {useLivenessPoll} from "../sessions/useLivenessPoll"

import {AgentPicker} from "./AgentPicker"
import type {HeroState} from "./hero/BuilderHero"
import {MoreIdeasDialog} from "./MoreIdeasDialog"
import {NewAgentIdeas} from "./NewAgentIdeas"
import {NewBuilderChat} from "./NewBuilderChat"
import {PageQuickActions} from "./PageQuickActions"
import type {AgentRef} from "./paneAgent"
import {useBuilderSlashSections} from "./useBuilderSlashSections"

/**
 * The conversation of one builder chat on the builder page. A new chat shows the hero, the
 * quick actions and "More ideas" (B01, B02); a new chat for a new agent shows ideas for one in
 * place of the quick actions. Every message carries the agent of the chip as
 * page context (design D13): the agent picked with "Optimize an agent", else the agent of the
 * pane. `/` picks an agent for the chip, and a click on the chip picks another. A removed chip
 * sends no agent.
 */
export const BuilderPageChat = ({
    builderRevisionId,
    sessionId,
    isNew,
    userId,
    workspaceId,
    projectId,
    paneAgent,
    activeTabKey,
    onFirstSend,
    onMessagesChanged,
    dialogContainer,
    chatName,
    newAgent = false,
}: {
    builderRevisionId: string
    sessionId: string
    /** A new chat, not one opened from the address: a chat that loads its messages is not new. */
    isNew: boolean
    userId: string
    workspaceId: string
    projectId: string
    /** The agent of the pane, the default context of a message. */
    paneAgent: AgentRef | null
    /** The key of the active builder tab: a change resets the chip to follow it. */
    activeTabKey: string | null
    /** The first message of a new chat left the composer. */
    onFirstSend: (agent: AgentRef | null) => void
    onMessagesChanged: (messages: UIMessage[]) => void
    /** Where "More ideas" opens: the page beside the sidebar (B02). */
    dialogContainer: HTMLElement | null
    /** The chat's name, shown above messages sent with no agent. */
    chatName?: string
    /** A new chat for a new agent: ideas for one replace the quick actions about agents. */
    newAgent?: boolean
}) => {
    const t = useT(builderPageCatalog, builderContextCatalog)
    const store = useStore()
    const bumpLinkVersion = useSetAtom(builderChatLinkVersionAtom)
    const liveness = useLivenessPoll(projectId)
    const liveStream = liveness.data?.find((stream) => stream.session_id === sessionId)
    // The card offers "Always auto-approve" only in a session private to the reader.
    const privateSession = isPrivateToViewer(useSessionHeader(projectId, sessionId).data)

    const [hasMessages, setHasMessages] = useState(false)
    const [pickedAgent, setPickedAgent] = useState<AgentRef | null>(null)
    const [chipRemoved, setChipRemoved] = useState(false)
    const [ideasOpen, setIdeasOpen] = useState(false)
    const [heroState, setHeroState] = useState<HeroState>("idle")
    const chipAgent = chipRemoved ? null : (pickedAgent ?? paneAgent)
    // An agent tab that becomes active puts its agent on the chip; a Files or Settings tab keeps
    // the chip as it was (reset while rendering, so the old chip never shows).
    const [chipTab, setChipTab] = useState({key: activeTabKey, agent: paneAgent})
    if (chipTab.key !== activeTabKey) {
        setChipTab({key: activeTabKey, agent: paneAgent})
        if (paneAgent) {
            setPickedAgent(null)
            setChipRemoved(false)
        } else if (!pickedAgent && !chipRemoved && chipTab.agent) setPickedAgent(chipTab.agent)
    } else if (
        paneAgent &&
        chipTab.agent?.id === paneAgent.id &&
        chipTab.agent.name !== paneAgent.name
    ) {
        // The followed agent was renamed: keep its cached name current.
        setChipTab({key: activeTabKey, agent: paneAgent})
    }
    const pickAgent = useCallback((agent: AgentRef) => {
        setPickedAgent(agent)
        setChipRemoved(false)
    }, [])
    const router = useRouter()
    const startNewChat = useCallback(
        () => void router.push(`/w/${workspaceId}/p/${projectId}/builder`),
        [projectId, router, workspaceId],
    )
    const slashSections = useBuilderSlashSections({onPickAgent: pickAgent, onNewChat: startNewChat})

    const handleMessages = useCallback(
        (messages: UIMessage[]) => {
            setHasMessages(messages.length > 0)
            onMessagesChanged(messages)
        },
        [onMessagesChanged],
    )

    const hasMessagesRef = useRef(hasMessages)
    hasMessagesRef.current = hasMessages
    const beforeSend = useCallback(
        (text: string) => {
            if (!hasMessagesRef.current) onFirstSend(chipAgent)
            if (!chipAgent) return text
            if (rememberBuilderChat(userId, projectId, chipAgent.id, sessionId))
                bumpLinkVersion((version) => version + 1)
            const context: PageContext = {
                subject: {kind: "agent", id: chipAgent.id, name: chipAgent.name},
                agent: {id: chipAgent.id, name: chipAgent.name},
                has_unsaved_draft: store.get(viewFormDirtyAtom),
            }
            return withContextLine(context, text)
        },
        [bumpLinkVersion, chipAgent, onFirstSend, projectId, sessionId, store, userId],
    )

    // A ready request or an idea replaces the composer text and is not sent.
    const inputRef = useRef<RichChatInputHandle | null>(null)
    const fillComposer = useCallback((text: string) => {
        const input = inputRef.current
        if (!input) return
        void input.setMarkdown(text).then(() => {
            input.focus()
            setHeroState(text.trim() ? "typing" : "idle")
        })
    }, [])
    // The hero follows the composer: empty is "idle", text is "typing".
    const onComposerInput = () => {
        const text = inputRef.current?.getMarkdown() ?? ""
        setHeroState(text.trim() ? "typing" : "idle")
    }

    const chip = chipAgent ? (
        <span
            data-testid="builder-page-context-chip"
            className={cn(chipClass, "self-start pr-1")}
            title={`${t("builder.context.title")}: ${chipAgent.name}`}
        >
            <AgentPicker
                onPick={pickAgent}
                selectedId={chipAgent.id}
                trigger={
                    <Button
                        variant="ghost"
                        type="button"
                        aria-label={t("builder.page.changeAgent")}
                        className="focus-ring flex min-w-0 cursor-pointer items-center gap-1 rounded-sm border-0 bg-transparent p-0 text-inherit hover:text-foreground size-auto shrink font-[inherit] text-[length:inherit]"
                    >
                        <span className="truncate">{chipAgent.name}</span>
                    </Button>
                }
            />
            <SimpleTooltip title={t("builder.context.remove")}>
                <Button
                    variant="ghost"
                    type="button"
                    aria-label={t("builder.context.remove")}
                    onClick={() => {
                        setPickedAgent(null)
                        setChipRemoved(true)
                    }}
                    className="focus-ring flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-sm border-0 bg-transparent p-0 text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                    <X aria-hidden size={12} />
                </Button>
            </SimpleTooltip>
        </span>
    ) : null

    return (
        <ConversationRoleContext.Provider value="page">
            <BuilderChatContext.Provider value>
                <BuilderChatNameContext.Provider value={chatName ?? null}>
                    {/* The chat's file cards read this session's drive and open in the Files tab. */}
                    <DriveSessionProvider sessionId={sessionId} revisionId={builderRevisionId}>
                        <div
                            className="flex h-full min-h-0 flex-col"
                            onInputCapture={onComposerInput}
                        >
                            <LiveConversation
                                key={sessionId}
                                parentOwnsShell
                                entityId={builderRevisionId}
                                sessionId={sessionId}
                                projectId={projectId}
                                workspaceId={workspaceId}
                                running={Boolean(liveStream?.flags?.is_running)}
                                stopStateLoading={liveness.isLoading}
                                sessionTurnId={liveStream?.turn_id}
                                stoppingTurnId={liveStream?.stopping_turn_id}
                                sharedReader={Boolean(liveStream?.capabilities?.shared_reader)}
                                privateSession={privateSession}
                                beforeSend={beforeSend}
                                inputRef={inputRef}
                                hideSlashCommands
                                slashSections={slashSections}
                                composerPlaceholder={
                                    isNew && !hasMessages
                                        ? t("builder.page.placeholderNew")
                                        : t("builder.page.placeholder")
                                }
                                composerHeaderExtra={chip}
                                emptyState={<NewBuilderChat heroState={heroState} />}
                                // Above the composer (B01), only in a new chat once it has loaded.
                                aboveComposer={
                                    isNew ? (
                                        <div className="px-3 pb-2">
                                            {newAgent ? (
                                                <NewAgentIdeas
                                                    userId={userId}
                                                    onFill={fillComposer}
                                                    onMoreIdeas={() => setIdeasOpen(true)}
                                                />
                                            ) : (
                                                <PageQuickActions
                                                    onFill={fillComposer}
                                                    onPickAgent={pickAgent}
                                                    onMoreIdeas={() => setIdeasOpen(true)}
                                                />
                                            )}
                                        </div>
                                    ) : null
                                }
                                userMessageAccessory={sentContextDivider}
                                onMessagesChanged={handleMessages}
                            />
                            <MoreIdeasDialog
                                container={dialogContainer}
                                open={ideasOpen}
                                onOpenChange={setIdeasOpen}
                                onPick={(prompt) => {
                                    setIdeasOpen(false)
                                    fillComposer(prompt)
                                }}
                            />
                        </div>
                    </DriveSessionProvider>
                </BuilderChatNameContext.Provider>
            </BuilderChatContext.Provider>
        </ConversationRoleContext.Provider>
    )
}
