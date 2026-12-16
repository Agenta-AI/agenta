import {useCallback, useEffect, useMemo, useRef, useState} from "react"

import type {ChildUpdate} from "@agenta/chat/assets"
import {
    ApprovalDock,
    DockStack,
    useApprovalDockIdentity,
    useApprovalDockKey,
    type DockEntry,
} from "@agenta/chat/dock"
import {
    buildTurnViewModels,
    createExecutedToolIdentityCache,
    createTurnViewModelCache,
    getPendingApprovals,
} from "@agenta/chat/model"
import {sessionStatusAtomFamily} from "@agenta/chat/state"
import {fetchSessionRecordsAtom, isSessionFresh} from "@agenta/entities/session"
import {useT} from "@agenta/i18n"
import chatDockCatalog from "@agenta/i18n/catalogs/chat.dock"
import chatMobileScreenCatalog from "@agenta/i18n/catalogs/chat.mobileScreen"
import {projectIdAtom} from "@agenta/shared/state"
import {Badge} from "@agenta/ui/ui"
import type {UIMessage} from "ai"
import {useAtom, useAtomValue, useSetAtom} from "jotai"

import {ContentRail} from "@/components/ContentRail"
import {ContentRailCapContext} from "@/components/contentRailCap"
import {ScreenScaffold} from "@/components/ScreenScaffold"

import {useBindProjectContext} from "../context/useBindProjectContext"
import {pendingTasksAtom} from "../home/pendingTask"
import {AppShell} from "../nav/AppShell"
import {useLivenessPoll} from "../sessions/useLivenessPoll"

import {ChildSessionCardsContext} from "./childSessionCards"
import {ChildSessionLink} from "./ChildSessionLink"
import {conversationKey} from "./conversationKey"
import {ConversationRoleContext} from "./conversationRole"
import {ConversationRoot} from "./ConversationRoot"
import {dockAccessFor} from "./dockAccess"
import {LiveConversation} from "./LiveConversation"
import {usePublishPageSessionId} from "./pageSessionId"
import {ReadOnlyComposerNotice} from "./ReadOnlyComposerNotice"
import {heldCommitAtomFamily, selectedRevisionAtomFamily} from "./selectedRevision"
import type {SessionReadOnly} from "./sessionReadOnly"
import {SessionWorkspace} from "./SessionWorkspace"
import {ChatNoAccess} from "./states/ChatNoAccess"
import {ChatEmpty, ChatLoading} from "./states/ChatStates"
import {ChatUnreachable} from "./states/ChatUnreachable"
import {TranscriptTurns} from "./TranscriptTurns"
import {mergeAssistantRuns} from "./turnRuns"
import {useAgentEntity} from "./useAgentEntity"
import {useAgentVisibilityRecheck} from "./useAgentVisibilityRecheck"
import {useApprovalActions} from "./useApprovalActions"
import {useChatAccess} from "./useChatAccess"
import {useLeaveHeldTask} from "./useLeaveHeldTask"
import {usePageChildSessionCards} from "./usePageChildSessionCards"
import {useReferenceToolDisplays} from "./useReferenceToolDisplays"
import {useSessionTranscript} from "./useSessionTranscript"
import {useSessionWatch} from "./useSessionWatch"
import {useTranscriptAutoScroll} from "./useTranscriptAutoScroll"
import {viewFormDirtyAtom} from "./viewFormDirty"
import {watchAwarePollMs} from "./watchRelay"

/**
 * The chat screen router — mount it with `key={sessionId}` so per-session state resets.
 *
 * Once the session's agent resolves (owning workflow → latest revision), the LIVE screen mounts:
 * the shared conversation engine with sending, streaming, and engine-routed approvals. Until it
 * resolves — or for a session with no turns (nothing to invoke) — the read-only replay below
 * renders.
 */
export const ChatScreen = ({
    sessionId,
    projectId,
    workspaceId,
    agentId,
}: {
    sessionId: string
    projectId: string
    workspaceId: string
    /** Route-supplied agent for a session with no turns yet (started from Home's composer). */
    agentId?: string
}) => {
    // Every @agenta/* entity query gates on the shared session+project atoms; without this a
    // DIRECT load of a session URL leaves the workflow molecule disabled — the engine still
    // sends (the server uses the saved config), but config-derived UI (always-allow) never
    // qualifies. Home/Sessions bind it too; chat must not depend on having visited them.
    useBindProjectContext(projectId)
    // Warm the transcript as soon as the route names the session, so it races the agent chain.
    const boundProjectId = useAtomValue(projectIdAtom)
    const prefetchRecords = useSetAtom(fetchSessionRecordsAtom)
    useEffect(() => {
        if (!sessionId || boundProjectId !== projectId) return
        // A session minted here a moment ago has no records to read.
        if (isSessionFresh(sessionId)) return
        void prefetchRecords(sessionId).catch(() => undefined)
    }, [boundProjectId, prefetchRecords, projectId, sessionId])
    useLeaveHeldTask(sessionId, projectId)
    usePublishPageSessionId(sessionId)
    // A session the server does not list yet names its agent only in the route, and the rail's
    // link does not carry it. A first message waiting here names it too.
    const taskAgentId = useAtomValue(pendingTasksAtom)[sessionId]?.agentId
    const routeAgentId = agentId ?? taskAgentId
    const {
        entityId: latestEntityId,
        agentId: resolvedAgentId,
        followsAgent,
        resolving,
        refetchLatest,
        unreachable,
        agentHidden: entityAgentHidden,
        retry,
        retrying,
    } = useAgentEntity(sessionId, projectId, routeAgentId)
    const access = useChatAccess({
        sessionId,
        projectId,
        routeAgentId,
        agentHidden: entityAgentHidden,
    })
    // An agent made private while this screen is open: the session row read says so (one
    // request per recheck). Only a row that names no workflow re-reads the agent's revision.
    useAgentVisibilityRecheck({
        sessionId,
        checkedAt: access.checkedAt,
        enabled: Boolean(resolvedAgentId) && access.rowAgentHidden === null,
        refetch: refetchLatest,
    })
    // Shared again after it was hidden: read the agent's revision once to show it again.
    const rowHiddenBefore = useRef(access.rowAgentHidden)
    useEffect(() => {
        const before = rowHiddenBefore.current
        rowHiddenBefore.current = access.rowAgentHidden
        if (before === true && access.rowAgentHidden === false) void refetchLatest()
    }, [access.rowAgentHidden, refetchLatest])
    const agentHidden = access.agentHidden
    // A revision picked in the top bar pins the workspace to it — config AND the conversation's
    // invocation target, as on the desktop.
    const [pinnedRevisionId, pinRevision] = useAtom(selectedRevisionAtomFamily(sessionId))
    const setHeldCommit = useSetAtom(heldCommitAtomFamily(sessionId))
    // A hidden agent shows no configuration at all: no revision of it is held, pinned or mounted,
    // and one this screen pinned while the agent was visible goes when access to it does.
    const entityId = agentHidden ? null : (pinnedRevisionId ?? latestEntityId)
    useEffect(() => {
        if (!agentHidden) return
        pinRevision(null)
        setHeldCommit(null)
    }, [agentHidden, pinRevision, setHeldCommit])
    // A session starts pinned to the server's latest at the moment it opens. After that it moves
    // to a version the agent commits in this session (`LiveConversation` follows it), or to a
    // version made elsewhere, which the top bar applies when `autoUpdateRevision` allows it.
    const hasAgent = Boolean(latestEntityId)
    useEffect(() => {
        if (pinnedRevisionId || !hasAgent) return
        let live = true
        // Joins the read the switch already started instead of cancelling it for a second one.
        void refetchLatest({cancelRefetch: false}).then(({data, status}) => {
            if (live && status === "success" && data?.revisionId) pinRevision(data.revisionId)
        })
        return () => {
            live = false
        }
    }, [sessionId, pinnedRevisionId, hasAgent, refetchLatest, pinRevision])
    // Switching sessions re-runs the agent query, and while it is pending `entityId` is null.
    // Blanking on that would unmount the config pane and rebuild the workspace. Hold the last
    // resolved revision across the gap; the transcript itself is keyed by sessionId and swaps.
    const lastEntityIdRef = useRef<string | null>(null)
    if (entityId) lastEntityIdRef.current = entityId
    // Held only across a pending switch: a session that failed to load must not borrow the last
    // one, and neither may a session the reader cannot open or whose agent they cannot see.
    if (unreachable || agentHidden || access.blocked) lastEntityIdRef.current = null
    const heldEntityId = entityId ?? lastEntityIdRef.current
    // Held for the same gap: a blink to null re-scopes the files pane and the tab rail (#6542, #6544).
    const lastAgentIdRef = useRef<string | null>(null)
    if (resolvedAgentId) lastAgentIdRef.current = resolvedAgentId
    if (unreachable || access.blocked) lastAgentIdRef.current = null
    const heldAgentId = resolvedAgentId ?? lastAgentIdRef.current
    useReferenceToolDisplays(heldEntityId)
    // Only a FIRST load has nothing to hold — that is the one time a spinner is honest.
    const showLoading = resolving && !heldEntityId
    const liveness = useLivenessPoll(projectId)
    const liveStream = liveness.data?.find((s) => s.session_id === sessionId)
    // The sessions this chat started, as cards under the turn that started each.
    const {cards: childSessionCards, onMessagesChanged: onChildMessages} = usePageChildSessionCards(
        {
            projectId,
            workspaceId,
            chatId: sessionId,
        },
    )
    const running = Boolean(liveStream?.flags?.is_running)
    const sharedReader = Boolean(liveStream?.capabilities?.shared_reader)
    // This tab's run state knows of a send or an approval wait before liveness does.
    const runStatus = useAtomValue(sessionStatusAtomFamily(sessionId))
    const turnActive = running || runStatus === "running" || runStatus === "awaiting"
    // An open view form with edits holds the move too, until it is saved or closed.
    const viewFormDirty = useAtomValue(viewFormDirtyAtom)
    // Across a switch the bar still holds the last session's revision and agent, and an active
    // turn keeps the revision it started on, so neither may move this session's pin.
    const autoUpdateRevision =
        Boolean(entityId) && followsAgent && Boolean(liveness.data) && !turnActive && !viewFormDirty
    // A chat the reader cannot open gets a page of its own: no tab strip, no config pane and no
    // agent from the chat before it, so a private chat looks exactly like an unknown one.
    if (access.blocked) {
        return (
            <AppShell workspaceId={workspaceId} projectId={projectId}>
                <ScreenScaffold>
                    <ChatNoAccess
                        kind={access.blocked}
                        sessionsHref={`/w/${workspaceId}/p/${projectId}/sessions`}
                    />
                </ScreenScaffold>
            </AppShell>
        )
    }

    // The conversation is ALWAYS mounted — the mode only decides what sits beside it (and, on a
    // narrow frame, which of the two is on screen). Unmounting it on a mode flip would drop a
    // streaming turn.
    // Until the agent query settles, `entityId` is null for an agent-backed session too — so
    // committing to the replay branch here would tell the user the session is read-only when it
    // is not. `resolving` is query-PENDING, not fetching: a cached answer renders immediately.
    const chat = showLoading ? (
        <ChatLoading />
    ) : unreachable ? (
        <ChatUnreachable onRetry={retry} retrying={retrying} />
    ) : heldEntityId ? (
        <LiveConversation
            // Per SESSION only — see `conversationKey`. Keying it here and not the page keeps the
            // shell, the split and the config pane mounted while the transcript is rebuilt.
            key={conversationKey({sessionId, revisionId: heldEntityId})}
            parentOwnsShell
            entityId={heldEntityId}
            sessionId={sessionId}
            projectId={projectId}
            onRetryAccess={() => void access.retry()}
            workspaceId={workspaceId}
            running={running}
            stopStateLoading={liveness.isLoading}
            sessionTurnId={liveStream?.turn_id}
            stoppingTurnId={liveStream?.stopping_turn_id}
            sharedReader={sharedReader}
            agentId={heldAgentId}
            readOnly={access.readOnly}
            canSend={access.canSend}
            accessPending={access.accessPending}
            onMessagesChanged={onChildMessages}
        />
    ) : (
        <ReplayScreen
            // Per session, as the live conversation: its transcript state is per session, and a
            // kept screen showed the last session's turns for one render, which the per-session
            // transcript position would have saved under the new session.
            key={sessionId}
            embedded
            sessionId={sessionId}
            projectId={projectId}
            workspaceId={workspaceId}
            running={running}
            agentId={heldAgentId}
            readOnly={access.readOnly}
            canSend={access.canSend}
            onMessagesChanged={onChildMessages}
        />
    )

    return (
        <SessionWorkspace
            // Held, not raw: the config pane keys off this, and letting it blink to null mid-switch
            // is what unmounted the pane.
            entityId={heldEntityId}
            agentId={heldAgentId}
            agentResolving={resolving}
            linkEntityId={entityId}
            linkAgentId={resolvedAgentId}
            autoUpdateRevision={autoUpdateRevision}
            agentHidden={agentHidden}
            canSend={access.canSend}
            sessionId={sessionId}
            workspaceId={workspaceId}
            projectId={projectId}
            // The session's own conversation. The builder panel gives its chat the role "embedded".
            chat={
                <ConversationRoleContext.Provider value="page">
                    <ChildSessionCardsContext.Provider value={childSessionCards}>
                        {chat}
                    </ChildSessionCardsContext.Provider>
                </ConversationRoleContext.Provider>
            }
            deepLinks
        />
    )
}

/** The read-only replay (records poll + watch relay + detached approvals). */
const ReplayScreen = ({
    sessionId,
    projectId,
    workspaceId,
    running,
    agentId,
    readOnly = null,
    canSend = true,
    embedded = false,
    onMessagesChanged,
}: {
    sessionId: string
    projectId: string
    workspaceId: string
    running: boolean
    /** Scopes the session tab rail to this agent's sessions. */
    agentId?: string | null
    /** Why the reader cannot send, when the reason is sharing (a private agent, a Viewer). */
    readOnly?: SessionReadOnly | null
    /** False until the reader is known to be allowed to answer: the approval card answers nothing. */
    canSend?: boolean
    /** Rendered inside a workspace pane — the shell belongs to the parent. */
    embedded?: boolean
    /** Takes the transcript's messages, as the live conversation's prop does. */
    onMessagesChanged?: (messages: UIMessage[]) => void
}) => {
    const t = useT(chatMobileScreenCatalog)
    const tDock = useT(chatDockCatalog)
    // Tightened records cadence only while this foregrounded screen shows a running or pending
    // turn; derived from the previous render's messages, so it settles one render behind.
    const [pollMs, setPollMs] = useState(0)
    const {messages, state, refresh, retry, interactionChanged} = useSessionTranscript(
        sessionId,
        pollMs,
    )
    // Live relay: push-invalidate through the same tick body; while it is open the
    // poll below is only a safety net.
    const watch = useSessionWatch({
        sessionId,
        projectId,
        onRecordsChanged: refresh,
        onInteractionChanged: interactionChanged,
    })
    useEffect(() => onMessagesChanged?.(messages), [messages, onMessagesChanged])
    const pendingApprovals = useMemo(() => getPendingApprovals(messages), [messages])
    const pendingCount = pendingApprovals.length
    const approvals = useApprovalActions({sessionId, projectId})
    const basePollMs = pendingCount > 0 || running ? 7_500 : 0
    const nextPollMs = watchAwarePollMs(basePollMs, watch.connected)
    if (nextPollMs !== pollMs) setPollMs(nextPollMs)
    // One identity cache per session: the screen is mounted per session (`key` in `ChatScreen`).
    const [executedFor] = useState(createExecutedToolIdentityCache)
    // Without this every view model is a fresh object per poll, so TurnRow's memo never hits.
    const [turnCache] = useState(createTurnViewModelCache)
    const turns = useMemo(
        () => buildTurnViewModels(messages, {busy: false, executedFor, cache: turnCache}),
        [messages, executedFor, turnCache],
    )
    const visibleTurns = useMemo(
        () => mergeAssistantRuns(turns.filter((turn) => !turn.hidden)),
        [turns],
    )
    // Keyed on `turns` (new array per poll) so streamed growth also re-pins.
    const autoScroll = useTranscriptAutoScroll(turns, sessionId)
    const renderChildSession = useCallback(
        (update: ChildUpdate) => (
            <ChildSessionLink
                sessionId={update.sessionId}
                projectId={projectId}
                base={`/w/${workspaceId}/p/${projectId}`}
            />
        ),
        [projectId, workspaceId],
    )

    let body
    if (state === "loading") {
        body = <ChatLoading />
    } else if (state === "empty") {
        body = <ChatEmpty />
    } else if (state === "failed") {
        body = <ChatUnreachable onRetry={retry} retrying={false} />
    } else {
        body = (
            <ContentRail className="flex grow flex-col gap-3 p-4 pt-6 pb-[calc(1rem+env(safe-area-inset-bottom))]">
                <TranscriptTurns
                    turns={visibleTurns}
                    scrollerRef={autoScroll.ref}
                    sessionId={sessionId}
                    remoteRunning={running}
                    waitingOnUser={pendingCount > 0}
                    pending={running && !!visibleTurns[visibleTurns.length - 1]?.isUser}
                    renderChildSession={renderChildSession}
                />
            </ContentRail>
        )
    }

    const approvalIdentity = useApprovalDockIdentity(pendingApprovals)

    const approvalKey = useApprovalDockKey(pendingApprovals)
    const approvalAccess = dockAccessFor({
        readOnly,
        accessPending: !readOnly && !canSend,
        retry: () => undefined,
    })
    const approvalEntries: DockEntry[] =
        pendingApprovals.length > 0
            ? [
                  {
                      key: approvalKey,
                      kind: "approval",
                      name: approvalIdentity.name,
                      mark: approvalIdentity.mark,
                      status: tDock("chat.dock.statusApproval"),
                      render: () => (
                          <ApprovalDock
                              approvals={pendingApprovals}
                              respond={(id, approved, reason) =>
                                  approvals.respondOne({id, approved, reason})
                              }
                              respondAll={(ids, approved) => approvals.respondAll({ids, approved})}
                              access={approvalAccess}
                              composerHasDraft={false}
                          />
                      ),
                  },
              ]
            : []

    const scaffold = (
        <ScreenScaffold
            scrollRef={autoScroll.ref}
            onScroll={autoScroll.onScroll}
            // Same edge fades the live conversation wears.
            scrollStyle={{maskImage: autoScroll.edgeMask, WebkitMaskImage: autoScroll.edgeMask}}
            embedded={embedded}
            header={
                <>
                    {/* Why there is no composer. The session may still name an agent (the link
                        carries it) and only be missing a revision — don't claim it has none. */}
                    {readOnly ? null : (
                        <p className="text-muted-foreground border-border-muted m-0 shrink-0 border-x-0 border-t-0 border-b border-solid px-4 py-1.5 text-meta">
                            {agentId
                                ? t("chat.mobileScreen.readOnlyNoRevision")
                                : t("chat.mobileScreen.readOnlyNoAgent")}
                        </p>
                    )}
                    {running ? (
                        <div className="border-border shrink-0 border-b px-4 py-2">
                            <ContentRail className="flex items-center justify-between">
                                <Badge
                                    variant="info"
                                    icon={
                                        <span
                                            aria-hidden
                                            className="size-1.5 rounded-round bg-current"
                                        />
                                    }
                                >
                                    {t("chat.mobileScreen.running")}
                                </Badge>
                            </ContentRail>
                        </div>
                    ) : null}
                </>
            }
            footer={
                approvalEntries.length > 0 || readOnly ? (
                    <>
                        {approvalEntries.length > 0 ? (
                            <div className="shrink-0 px-4 pt-3">
                                <ContentRail>
                                    <DockStack entries={approvalEntries} />
                                </ContentRail>
                            </div>
                        ) : null}
                        {/* A sharing reason has its notice in the composer's place. */}
                        {readOnly ? <ReadOnlyComposerNotice text={readOnly.notice} /> : null}
                    </>
                ) : undefined
            }
        >
            {body}
        </ScreenScaffold>
    )

    // The read-only replay is a conversation too: its approval card answers keys by the focus.
    // Its rails take the session column, as the live conversation's do.
    const rootedScaffold = (
        <ContentRailCapContext.Provider value="max-w-content-md">
            <ConversationRoot>{scaffold}</ConversationRoot>
        </ContentRailCapContext.Provider>
    )
    return embedded ? (
        rootedScaffold
    ) : (
        <AppShell workspaceId={workspaceId} projectId={projectId}>
            {rootedScaffold}
        </AppShell>
    )
}
