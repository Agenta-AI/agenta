import {useCallback, useEffect, useMemo, useRef, useState} from "react"

import type {ComposerFeatures} from "@agenta/chat/components"
import {ChildSessionsContext} from "@agenta/chat/transcript"
import type {RichChatInputHandle} from "@agenta/editor/rich-chat-input"
import {builderAgentRevisionIdQueryAtom, workflowMolecule} from "@agenta/entities/workflow"
import {DriveSessionProvider, SessionFilesDrawer} from "@agenta/entity-ui/drive"
import {useT} from "@agenta/i18n"
import agentLayoutPhoneCatalog from "@agenta/i18n/catalogs/agentLayout.phone"
import builderAskCatalog from "@agenta/i18n/catalogs/builder.ask"
import builderPanelCatalog from "@agenta/i18n/catalogs/builder.panel"
import {firstReadFailed} from "@agenta/shared/utils"
import {useSystemBack} from "@agenta/ui/view-stack"
import {useQueryClient} from "@tanstack/react-query"
import {atom, useAtomValue, useSetAtom, useStore} from "jotai"
import Router from "next/router"

import {useAgentRow} from "../agent-layout/useAgentRow"
import {NextStepsContext, nextStepPageHref, type NextStepsActions} from "../builder-page/nextSteps"
import {OpenAgentContext, type OpenAgent} from "../builder-page/openAgent"
import {BuilderChatContext} from "../chat/builderChat"
import {ConversationRoleContext} from "../chat/conversationRole"
import {LiveConversation} from "../chat/LiveConversation"
import {pageSessionIdAtom} from "../chat/pageSessionId"
import {ChatUnreachable} from "../chat/states/ChatUnreachable"
import {useChildSessionsView} from "../chat/useChildSessionsView"
import {useComposerPrefill} from "../chat/useComposerPrefill"
import {useSessionHeader} from "../chat/useSessionHeader"
import {viewFormDirtyAtom} from "../chat/viewFormDirty"
import {useLivenessPoll} from "../sessions/useLivenessPoll"

import {builderChatHref} from "./builderChatHref"
import {rememberBuilderChat} from "./builderChatLink"
import {readBuilderChatParam} from "./builderChatParam"
import {BuilderHeader, TITLE_MENU_CHATS} from "./BuilderHeader"
import type {BuilderPanelProps} from "./BuilderPanel"
import {ChatHistory} from "./ChatHistory"
import {ContextChip} from "./ContextChip"
import {readLastShownChat, setLastShownChat} from "./lastShownChat"
import {newBuilderSessionId} from "./newBuilderSession"
import {NewChatIntro} from "./NewChatIntro"
import {sessionToOpen} from "./openRule"
import {
    pickedPagePartAtom,
    subjectKey,
    withContextLine,
    type BuilderSubject,
    type PageContext,
} from "./pageContext"
import {pageDraftDirtyAtom} from "./pageDraft"
import {readPagePart, removedPagePartAtom} from "./pagePart"
import {QuickActions} from "./QuickActions"
import {RecentChats} from "./RecentChats"
import {sentContextDivider} from "./SentContextDivider"
import {BuilderChatLoading} from "./states/BuilderChatLoading"
import {BuilderComposerLoading} from "./states/BuilderComposerLoading"
import {keepChatBesideAgent, swapToAgent} from "./swapToAgent"
import {giveTypedDraft} from "./typedWhileLoading"
import {builderChatLinkVersionAtom, useBuilderChatList} from "./useBuilderChatList"

/** The builder's agent is the platform's: its `/` commands are not the person's to change. */
const NO_SLASH: Partial<ComposerFeatures> = {slash: false}

/** Frames to wait for the composer to mount before the open focus gives up. */
const FOCUS_FRAMES = 60

/** A boolean, so a switch between two sessions renders nothing here (only the chip reads the id). */
const onSessionPageAtom = atom((get) => Boolean(get(pageSessionIdAtom)))

/**
 * The builder chat of one user about the subject of the screen: an agent, a skill, an automation
 * or a whole list. When it mounts and when the subject changes, it opens the newest chat about the
 * subject if it ran in the last 2 days or still runs, and a new chat otherwise. A move to another
 * session of the same agent changes nothing here: only the context chip reads the page. Every
 * message carries the page context as a context line that only the model reads.
 */
export const BuilderChat = ({
    subject: givenSubject,
    workspaceId,
    projectId,
    userId,
    onClose,
    onPageHref,
    phone = false,
    autoFocus = false,
}: BuilderPanelProps & {userId: string}) => {
    const t = useT(builderPanelCatalog)
    const tAsk = useT(builderAskCatalog)
    const tPhone = useT(agentLayoutPhoneCatalog)
    const agentId = givenSubject.kind === "agent" ? givenSubject.id : ""
    const {row} = useAgentRow(agentId)
    // The list leaves out an archived agent: its workflow then names it.
    const artifactName = useAtomValue(workflowMolecule.selectors.artifactName(agentId))
    const artifactSlug = useAtomValue(workflowMolecule.selectors.artifactSlug(agentId))
    // An agent subject may arrive with no name yet: the agent list names it.
    const name =
        "name" in givenSubject
            ? givenSubject.name ||
              (agentId ? row?.name || row?.slug || artifactName || artifactSlug || "" : "")
            : ""
    const key = subjectKey(givenSubject)
    // Kept by value: the page rebuilds the subject object on every render.
    const subject = useMemo<BuilderSubject>(
        () => ("id" in givenSubject ? {...givenSubject, name} : givenSubject),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [key, name],
    )
    const onSessionPage = useAtomValue(onSessionPageAtom)
    const builder = useAtomValue(builderAgentRevisionIdQueryAtom)
    const builderRevisionId = builder.data ?? null

    // Null: the open rule waits for the chat list. Mounted per agent (`BuilderPanel` keys it), so
    // another agent runs the rule again and never shows the last agent's chat.
    // A new browser tab of the agent's page opens on the chat its link names (design D10); once the
    // panel showed a chat, the last shown chat wins, so a remount on the same page keeps it.
    const [builderSessionId, setBuilderSessionId] = useState<string | null>(() => {
        const last = readLastShownChat(userId, projectId)
        const known =
            last?.subject === key
                ? last.builderSessionId
                : givenSubject.kind === "agent"
                  ? readBuilderChatParam()
                  : null
        if (known) giveTypedDraft(known)
        return known
    })
    const [view, setView] = useState<"chat" | "history">("chat")
    useSystemBack(phone && view === "history" ? 1 : 0, "view", () => setView("chat"))

    const recent = useBuilderChatList({userId, projectId, subjectKey: key})
    const liveness = useLivenessPoll(projectId)
    const isRunning = useCallback(
        (id: string) =>
            Boolean(liveness.data?.find((stream) => stream.session_id === id)?.flags?.is_running),
        [liveness.data],
    )

    // A removed chip or a picked item belongs to the subject it was set on: another starts clean.
    const setRemovedPagePart = useSetAtom(removedPagePartAtom)
    const setPicked = useSetAtom(pickedPagePartAtom)
    useEffect(() => {
        setRemovedPagePart(null)
        setPicked(null)
    }, [setRemovedPagePart, setPicked])

    const show = useCallback((id: string) => {
        setBuilderSessionId(id)
        setView("chat")
    }, [])
    // The open rule, once the list answered (no stored chat answers at once). A failed list
    // opens a new chat; "Recent chats" then says it could not load.
    // A chat that still runs opens too: wait for liveness as well as the list.
    const ruleReady = builderSessionId === null && !recent.pending && !liveness.isLoading
    useEffect(() => {
        if (!ruleReady) return
        const opens =
            (!recent.failed && sessionToOpen(recent.rows, Date.now(), isRunning)) ||
            newBuilderSessionId()
        giveTypedDraft(opens)
        setBuilderSessionId(opens)
    }, [ruleReady, recent.failed, recent.rows, isRunning])
    useEffect(() => {
        if (builderSessionId) setLastShownChat(userId, projectId, key, builderSessionId)
    }, [builderSessionId, userId, projectId, key])
    // Not linked to the agent yet: a chat with no message.
    const isUnlinked = !builderSessionId || !recent.sessionIds.includes(builderSessionId)

    const store = useStore()
    const queryClient = useQueryClient()
    const bumpLinkVersion = useSetAtom(builderChatLinkVersionAtom)
    // Read when the message leaves the composer, so the context is the page of that moment; the
    // queue keeps the result, so a retry or a resume sends the same snapshot.
    const beforeSend = useCallback(
        (text: string) => {
            if (!builderSessionId) return undefined
            const page = readPagePart(store, queryClient, projectId)
            const context: PageContext = {
                subject,
                ...(subject.kind === "agent" ? {agent: {id: subject.id, name: subject.name}} : {}),
                ...(page ? {page} : {}),
                has_unsaved_draft: store.get(viewFormDirtyAtom) || store.get(pageDraftDirtyAtom),
            }
            if (rememberBuilderChat(userId, projectId, key, builderSessionId))
                bumpLinkVersion((version) => version + 1)
            return withContextLine(context, text)
        },
        [store, queryClient, subject, key, userId, projectId, builderSessionId, bumpLinkVersion],
    )

    const pageHref = builderSessionId
        ? builderChatHref({
              workspaceId,
              projectId,
              sessionId: builderSessionId,
              tab:
                  subject.kind === "agent" || subject.kind === "automation"
                      ? {kind: subject.kind, id: subject.id}
                      : null,
          })
        : null
    useEffect(() => onPageHref(pageHref), [pageHref, onPageHref])

    const header = useSessionHeader(projectId, isUnlinked ? "" : builderSessionId)
    const storedName = isUnlinked
        ? undefined
        : header.data?.name?.trim() ||
          recent.rows.find((entry) => entry.session_id === builderSessionId)?.name?.trim()
    const nameLoading = !builderSessionId || (!isUnlinked && !storedName && header.isPending)
    const title = storedName || (nameLoading ? null : t("builder.panel.newChat"))

    const liveStream = useMemo(
        () => liveness.data?.find((stream) => stream.session_id === builderSessionId),
        [liveness.data, builderSessionId],
    )

    // The builder's test sessions; "View" opens one as the page's session, the panel stays open.
    const {view: childSessions, onMessagesChanged: onChildMessages} = useChildSessionsView({
        projectId,
        workspaceId,
        chatId: builderSessionId ?? "",
    })

    // In the panel an agent opens on its own page, with this panel open on this chat.
    const openAgent = useMemo<OpenAgent | null>(
        () =>
            builderSessionId
                ? // A view of the agent (its version history) opens over the chat.
                  (agent, view) =>
                      view
                          ? undefined
                          : void swapToAgent({
                                store,
                                userId,
                                projectId,
                                workspaceId,
                                chatId: builderSessionId,
                                agentId: agent.id,
                            })
                : null,
        [builderSessionId, projectId, store, userId, workspaceId],
    )
    // "Test it" is a new session on that page; a step opens the page that does it.
    const nextSteps = useMemo<NextStepsActions | null>(() => {
        if (!builderSessionId || !openAgent) return null
        const base = `/w/${workspaceId}/p/${projectId}`
        return {
            testIt: (agent) => void openAgent(agent),
            openStep: (agent, kind) => {
                keepChatBesideAgent({
                    store,
                    userId,
                    projectId,
                    chatId: builderSessionId,
                    agentId: agent.id,
                })
                void Router.push(nextStepPageHref(base, agent.id, kind))
            },
        }
    }, [builderSessionId, openAgent, projectId, store, userId, workspaceId])

    // A ready request replaces the composer text and is not sent.
    const inputRef = useRef<RichChatInputHandle | null>(null)
    useComposerPrefill(inputRef)
    const fillComposer = useCallback((text: string) => {
        const input = inputRef.current
        if (!input) return
        void input.setMarkdown(text).then(() => input.focus())
    }, [])

    // The person came to type (FORM-03): the composer takes the focus once it is there.
    const ready = Boolean(builderSessionId && builderRevisionId)
    useEffect(() => {
        if (!autoFocus || !ready) return
        let frame = 0
        let tries = 0
        const focus = () => {
            const input = inputRef.current
            if (input) input.focus()
            else if (++tries < FOCUS_FRAMES) frame = requestAnimationFrame(focus)
        }
        frame = requestAnimationFrame(focus)
        return () => cancelAnimationFrame(frame)
    }, [autoFocus, ready])

    const readyRequests = isUnlinked ? (
        <QuickActions subject={subject} onPick={fillComposer} />
    ) : null
    const contextChip = <ContextChip projectId={projectId} subject={subject} />
    // No builder in this project shows the same line as a read that failed.
    const unreachable = firstReadFailed(builder) || (!builder.isPending && !builderRevisionId)
    let body
    if (unreachable)
        body = (
            <ChatUnreachable
                title={t("builder.panel.unreachable")}
                onRetry={() => void builder.refetch()}
                retrying={builder.isFetching}
            />
        )
    else if (!builderRevisionId || !builderSessionId)
        body = (
            <BuilderChatLoading
                composer={
                    <BuilderComposerLoading
                        placeholder={t("builder.panel.placeholder")}
                        sessionId={builderSessionId ?? undefined}
                        header={contextChip}
                    />
                }
            />
        )
    else
        body = (
            // The builder chat's own drive: its file cards never read the page session's drive.
            <DriveSessionProvider sessionId={builderSessionId} revisionId={builderRevisionId}>
                <LiveConversation
                    key={builderSessionId}
                    parentOwnsShell
                    entityId={builderRevisionId}
                    sessionId={builderSessionId}
                    projectId={projectId}
                    workspaceId={workspaceId}
                    running={Boolean(liveStream?.flags?.is_running)}
                    stopStateLoading={liveness.isLoading}
                    sessionTurnId={liveStream?.turn_id}
                    stoppingTurnId={liveStream?.stopping_turn_id}
                    sharedReader={Boolean(liveStream?.capabilities?.shared_reader)}
                    beforeSend={beforeSend}
                    inputRef={inputRef}
                    composerFeatures={NO_SLASH}
                    composerPlaceholder={t("builder.panel.placeholder")}
                    composerHeaderExtra={contextChip}
                    emptyState={
                        <div className="flex flex-col gap-4 pt-8">
                            <div className="pb-5">
                                <NewChatIntro subject={subject} />
                            </div>
                            {readyRequests}
                            {isUnlinked ? (
                                <RecentChats
                                    rows={recent.rows}
                                    failed={recent.failed}
                                    retrying={recent.retrying}
                                    onRetry={recent.retry}
                                    onOpen={show}
                                    onViewAll={() => setView("history")}
                                />
                            ) : null}
                        </div>
                    }
                    afterMessages={readyRequests}
                    userMessageAccessory={sentContextDivider}
                    onMessagesChanged={onChildMessages}
                />
                <SessionFilesDrawer sessionId={builderSessionId} />
            </DriveSessionProvider>
        )

    return (
        <div data-testid="builder-panel" className="flex h-full min-h-0 flex-col">
            {view === "history" ? (
                <ChatHistory
                    userId={userId}
                    projectId={projectId}
                    subjectKey={key}
                    emptyText={
                        subject.kind === "agent"
                            ? t("builder.panel.noChatsYet")
                            : tAsk("builder.ask.noChatsYet")
                    }
                    onBack={() => setView("chat")}
                    onOpen={show}
                    onNewChat={() => show(newBuilderSessionId())}
                />
            ) : (
                <BuilderHeader
                    title={title}
                    sessionId={builderSessionId}
                    menuRows={recent.rows.slice(0, TITLE_MENU_CHATS)}
                    onOpenChat={show}
                    onOpenHistory={() => setView("history")}
                    onNewChat={() => show(newBuilderSessionId())}
                    back={
                        phone
                            ? {
                                  title: onSessionPage
                                      ? tPhone("agentLayout.phone.session")
                                      : undefined,
                                  onBack: onClose,
                              }
                            : undefined
                    }
                />
            )}
            {/* The builder chat is the "embedded" conversation: its keys answer only while the
                focus is in it, never the session's own approval card. It stays mounted under the
                history, so its composer text and scroll position are there on the way back. */}
            <ConversationRoleContext.Provider value="embedded">
                <BuilderChatContext.Provider value>
                    <ChildSessionsContext.Provider value={childSessions}>
                        <OpenAgentContext.Provider value={openAgent}>
                            <NextStepsContext.Provider value={nextSteps}>
                                <div className={view === "history" ? "hidden" : "min-h-0 flex-1"}>
                                    {body}
                                </div>
                            </NextStepsContext.Provider>
                        </OpenAgentContext.Provider>
                    </ChildSessionsContext.Provider>
                </BuilderChatContext.Provider>
            </ConversationRoleContext.Provider>
        </div>
    )
}
