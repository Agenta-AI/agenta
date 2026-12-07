import {
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
    type MutableRefObject,
    type ReactNode,
} from "react"

import {
    latestTurnId,
    type ChildUpdate,
    resolveStopExecution,
    shouldShowStopControl,
    restoreRefusedSend as restoreRefusedSendInto,
    scrollEdgeMask,
} from "@agenta/chat/assets"
import {
    ConnectionDock,
    ConnectionFocusProvider,
    ConnectionPeek,
    ConnectionWarningStrip,
    ElicitationDock,
    ModelSetupBanner,
    QueuedMessagesDock,
} from "@agenta/chat/components"
import type {QueuedMessage} from "@agenta/chat/hooks"
import {
    useAgentConversation,
    useAgentModelKeyStatus,
    useAgentModelSetup,
    useConnectionDock,
    useElicitationDock,
    useSecretDock,
    useComposerAttachments,
} from "@agenta/chat/hooks"
import {
    getInteractionAvailability,
    getLivePendingApprovals,
    isSessionTurnStopping,
    refusedSendReason,
    SendRefusedError,
    type TurnViewModel,
} from "@agenta/chat/model"
import {resolveToolDisplay} from "@agenta/chat/skin"
import {getSessionTurnId} from "@agenta/chat/state"
import {QuoteSelectionLayer} from "@agenta/editor/quote-selection"
import type {RichChatInputHandle, SlashCommandSection} from "@agenta/editor/rich-chat-input"
import {
    cancelSessionExecution,
    dropUnacceptedLocalSessionAtom,
    isSessionFresh,
    markLocalSessionAcceptedAtom,
    registerLocalSessionAtom,
} from "@agenta/entities/session"
import {
    builderAgentModelPendingAtomFamily,
    invalidateAgentCommittedRevisionCache,
    workflowBuildKitOverlayReadyAtomFamily,
    workflowMolecule,
} from "@agenta/entities/workflow"
import {AgentIntroCard} from "@agenta/entity-ui/agent"
import {SecretRequestDock} from "@agenta/entity-ui/clientTools"
import {modelSetupPlaceholder} from "@agenta/entity-ui/needs-setup"
import {PersonalAccountsCard} from "@agenta/entity-ui/onboarding"
import {createT, useT} from "@agenta/i18n"
import chatMobileComposerCatalog from "@agenta/i18n/catalogs/chat.mobileComposer"
import chatMobileLiveCatalog from "@agenta/i18n/catalogs/chat.mobileLive"
import {isOnScreen, isOverlayOpen} from "@agenta/shared/utils"
import {message, modal} from "@agenta/ui/app-message"
import {ChatBubble} from "@agenta/ui/components/presentational"
import {IconTile} from "@agenta/ui/composed"
import {isAltChord} from "@agenta/ui/shortcuts"
import {cn} from "@agenta/ui/styles"
import {Button} from "@agenta/ui/ui"
import {
    Key,
    Question,
    ShieldCheck,
    UserCircle,
    type Icon as PhosphorIcon,
} from "@phosphor-icons/react"
import {useQueryClient} from "@tanstack/react-query"
import type {FileUIPart, UIMessage} from "ai"
import {useAtomValue, useSetAtom, useStore} from "jotai"
import dynamic from "next/dynamic"

import {ContentRail} from "@/components/ContentRail"
import {ContentRailCapContext} from "@/components/contentRailCap"
import {ScreenScaffold} from "@/components/ScreenScaffold"

import {useBuilderCommitChecks} from "../builder/useBuilderCommitChecks"
import {useProjectPermission} from "../context/useProjectPermission"
import {
    failPendingTaskAtom,
    keepFailedSendAtom,
    pendingTasksAtom,
    sendPendingTaskAtom,
} from "../home/pendingTask"
import {AppShell} from "../nav/AppShell"
import {livenessQueryKey, useLivenessUpdatedAt} from "../sessions/useLivenessPoll"
import {CreditAlertStrip} from "../wallet/CreditAlertStrip"
import {useWalletSummary, walletSummaryKey} from "../wallet/useWalletSummary"

import {ApprovalDock} from "./ApprovalDock"
import {useIsBuilderChat} from "./builderChat"
import {waitForBuildKit} from "./buildKitWait"
import {ChangeResultHostContext} from "./changeResultHost"
import {ChildSessionApproval} from "./ChildSessionApproval"
import {ChildSessionLink} from "./ChildSessionLink"
import {createCommitFollower} from "./commitFollower"
import {committedRevisionIds} from "./committedRevisionIds"
import {Composer} from "./Composer"
import {ConnectModelStrip} from "./ConnectModelStrip"
import {ownsShortcutAt} from "./conversationFocus"
import {useConversationRole} from "./conversationRole"
import {ConversationRoot} from "./ConversationRoot"
import {DockStack, type StackedDock} from "./DockStack"
import {hasUnsavedConfigEdits} from "./hasUnsavedConfigEdits"
import {MODEL_KEY_WAIT_LIMIT_MS, pendingTaskDecision} from "./pendingTaskPolicy"
import {ReadOnlyComposerNotice} from "./ReadOnlyComposerNotice"
import {heldCommitAtomFamily, selectedRevisionAtomFamily} from "./selectedRevision"
import type {SessionReadOnly} from "./sessionReadOnly"
import {refreshOnSetupFailure} from "./setupFailureRefresh"
import {ChatLoading} from "./states/ChatStates"
import {PendingTaskError} from "./states/PendingTaskError"
import {cancelledStopAction} from "./stopHereState"
import {SuggestedReplyHostContext, useSuggestedReplyHost} from "./suggestedReplyHost"
import {TranscriptTurns} from "./TranscriptTurns"
import {mobileTurnRowClass} from "./turnRowClass"
import {mergeAssistantRuns} from "./turnRuns"
import {deriveMobileRemoteTurnPresentation, showTrailingWorkingPulse} from "./turnStatus"
import {useApprovalActions, type ApprovalActions} from "./useApprovalActions"
import {useChildApprovals} from "./useChildApprovals"
import {useManageModelProviders} from "./useManageModelProviders"
import {usePersonalSetupStep} from "./usePersonalSetupStep"
import {useSessionWatch} from "./useSessionWatch"
import {useStartBlankSession} from "./useStartBlankSession"
import {useTranscriptAutoScroll} from "./useTranscriptAutoScroll"

const tNow = createT(chatMobileLiveCatalog)

/** What a dock behind the stack shows when it lifts: a 16px Mark and its title. */
const dockPeek = (Glyph: PhosphorIcon, title: string) => (
    <>
        <IconTile aria-hidden size={16}>
            <Glyph />
        </IconTile>
        <span className="truncate">{title}</span>
    </>
)

// Loaded on the first Set up that no Configuration pane can take.
const ProvidersDrawer = dynamic(
    () => import("./RunErrorProviderDrawer").then((m) => m.RunErrorProviderDrawer),
    {ssr: false},
)

/** A scroll edge mask without its top fade. */
const withoutTopFade = (mask: string): string =>
    mask === scrollEdgeMask(true, true)
        ? scrollEdgeMask(false, true)
        : mask === scrollEdgeMask(true, false)
          ? "none"
          : mask

/** The caret is in a field that is not ours — leave it there. */
const isTypingElsewhere = (active: Element | null): boolean =>
    active instanceof HTMLElement &&
    active !== document.body &&
    (active.isContentEditable || active.tagName === "INPUT" || active.tagName === "TEXTAREA")

/**
 * The LIVE conversation screen — the same engine the desktop chat runs on
 * (`useAgentConversation`: transport, streaming, hydration from records, localStorage cache,
 * queue, approvals, persistence), with mobile's skin: TurnRow transcript, the bottom approval
 * dock, and the pinned composer. Mount with `key={sessionId}`.
 *
 * Approvals route through the ENGINE (approve/deny ride the stream transport and auto-resume,
 * for live and restored gates alike). Steer (deny + redirect note) keeps mobile's detached
 * resume path; after it fires, the records change and the watch relay's `revalidate()` folds
 * the resumed turn in.
 */
export const LiveConversation = ({
    entityId,
    sessionId,
    projectId,
    workspaceId,
    running,
    stopStateLoading,
    sessionTurnId,
    stoppingTurnId,
    sharedReader,
    agentId,
    readOnly = null,
    canSend = true,
    accessPending = false,
    parentOwnsShell = false,
    beforeSend,
    emptyState,
    composerHeaderExtra,
    aboveComposer,
    belowComposer,
    newChatFooter,
    newChatLayout,
    composerPlaceholder,
    inputRef,
    hideSlashCommands = false,
    slashSections,
    hideComposer = false,
    userMessageAccessory,
    onMessagesChanged,
}: {
    entityId: string
    sessionId: string
    projectId: string
    workspaceId: string
    /** Backend liveness (cross-device) — shows the running strip even when this device idles. */
    running: boolean
    /** Initial liveness load and durable Stop ownership for remount recovery. */
    stopStateLoading: boolean
    sessionTurnId?: string | null
    stoppingTurnId?: string | null
    /** Backend-advertised ability to receive display-only live frames from another sender. */
    sharedReader: boolean
    /** Scopes the session tab rail to this agent's sessions. */
    agentId?: string | null
    /** The reader cannot send (`!sharing.can_send`): a notice takes the composer's place. */
    readOnly?: SessionReadOnly | null
    /**
     * The reader may write here. False while read-only and while the sharing state is not known
     * yet: every control that sends, approves, answers or re-runs is off, shortcuts included.
     */
    canSend?: boolean
    /** The session row read has not answered yet. */
    accessPending?: boolean
    /**
     * Rendered inside a workspace pane — the shell and its rail belong to the parent. Layout only:
     * the conversation's role ("page" or "embedded" builder chat) comes from `ConversationRoleContext`.
     */
    parentOwnsShell?: boolean
    /**
     * Called when a message leaves the composer, with the person's trimmed words. Returns the
     * text the model reads instead (the builder chat puts its context line first); the words
     * stay the text the person sees. Omitted, the words are what the model reads.
     */
    beforeSend?: (text: string) => string | undefined
    /** Shown in place of the agent's intro card while the conversation has no message. */
    emptyState?: ReactNode
    /** Inside the composer frame, above the editor (the builder's context chip). */
    composerHeaderExtra?: ReactNode
    /** Directly above the composer while the chat is new (the builder page's quick actions). */
    aboveComposer?: ReactNode
    /** Under the composer (the builder's quick actions). */
    belowComposer?: ReactNode
    /** At the bottom of a new chat, under everything else (the builder panel's recent chats). */
    newChatFooter?: ReactNode
    /** A new chat groups empty state, composer and `belowComposer` in the middle or at the top. */
    newChatLayout?: "middle" | "top"
    /** The composer's placeholder when it is not gated. */
    composerPlaceholder?: string
    /** The host's handle on the composer input, so the host can write into it. */
    inputRef?: MutableRefObject<RichChatInputHandle | null>
    /** The `/` palette would change the agent's own configuration: offer none (the builder). */
    hideSlashCommands?: boolean
    /** The host's own `/` palette, in place of the agent's commands. */
    slashSections?: SlashCommandSection[]
    /**
     * No composer and no model or credit strips: a finished automation run is read here only.
     * Its approval and connect cards still answer.
     */
    hideComposer?: boolean
    /**
     * Shown with each sent user message, from the message as stored (with its full text), given
     * the shown messages before it (none for the first shown turn). Its chat drops the top fade.
     */
    userMessageAccessory?: (message: UIMessage, earlier: UIMessage[]) => ReactNode
    /** Called after the messages change (the builder page reads its tool results). */
    onMessagesChanged?: (messages: UIMessage[]) => void
}) => {
    const t = useT(chatMobileLiveCatalog, chatMobileComposerCatalog)
    // The builder's own chat: its answers carry the author line and its cards no always-allow.
    const builderChat = useIsBuilderChat()
    const role = useConversationRole()
    // The composer reads "Message <agent>" in the agent's own chat.
    const agentName = useAtomValue(workflowMolecule.selectors.artifactName(entityId))
    // Subscribed HERE, not in ChatScreen: this timestamp moves on every poll tick even when the
    // payload is identical, so reading it higher up re-rendered the config pane and its drawers.
    const livenessUpdatedAt = useLivenessUpdatedAt(projectId)
    const startBlankSession = useStartBlankSession(`/w/${workspaceId}/p/${projectId}`)
    // The approvals that the sessions this chat's agent created wait on.
    const childApprovals = useChildApprovals({sessionId, projectId})
    // A child update, in the queue or the transcript, names its child session and links it.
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
    // The composer's input handle. Declared here because the released task puts its text back in
    // the composer, rewind (far below) refills it the same way, and a refused send comes back
    // through it too.
    const ownComposerRef = useRef<RichChatInputHandle | null>(null)
    const composerRef = inputRef ?? ownComposerRef
    const modelPickerRef = useRef<(() => void) | null>(null)
    // Quote-to-reply anchors its pill and note box inside the transcript rail.
    const quoteRootRef = useRef<HTMLDivElement>(null)
    // The composer's tray, owned here for the same reason: a refusal that arrives after the send
    // resolved has to put the files back from outside the composer's own submit.
    const attachments = useComposerAttachments({sessionId, largeFilesToDrive: true})
    const {restoreAttachments, setRejections} = attachments
    const restoreRefusedSend = useCallback(
        async (message: QueuedMessage) => {
            const taken = await restoreRefusedSendInto(
                composerRef.current,
                {
                    text: message.text,
                    stagedFiles: message.stagedFiles ?? [],
                    fileParts: message.fileParts ?? [],
                },
                restoreAttachments,
            )
            if (taken) setRejections([{name: "Message", reason: "wasn't sent — try again."}])
            return taken
        },
        [restoreAttachments, setRejections, composerRef],
    )

    // The rail row for a fresh session follows its first send: admitted keeps it until the server
    // lists the session, rejected or refused drops it (nothing will ever list that session).
    const registerLocalSession = useSetAtom(registerLocalSessionAtom)
    const markLocalSessionAccepted = useSetAtom(markLocalSessionAcceptedAtom)
    const dropUnacceptedLocalSession = useSetAtom(dropUnacceptedLocalSessionAtom)
    // A send outlives this screen. One that fails after the user left has no composer to go back
    // to, so its session stays listed and the message waits as a failed task for their return.
    const keepFailedSend = useSetAtom(keepFailedSendAtom)
    const onScreenRef = useRef(false)
    useEffect(() => {
        onScreenRef.current = true
        return () => {
            onScreenRef.current = false
        }
    }, [])
    const sendFailed = useCallback(
        (
            message: {text: string; executionText?: string; fileParts?: FileUIPart[]},
            error?: unknown,
        ) => {
            refreshOnSetupFailure(error instanceof SendRefusedError ? error.refusalCode : null)
            if (onScreenRef.current) {
                dropUnacceptedLocalSession(sessionId)
                return
            }
            keepFailedSend({
                sessionId,
                task: {
                    agentId: agentId ?? entityId,
                    text: message.text,
                    // A retry sends the snapshot it was sent with, not the page of the retry.
                    ...(message.executionText !== undefined
                        ? {executionText: message.executionText}
                        : {}),
                    parts: message.fileParts,
                    failureReason: refusedSendReason(error) ?? undefined,
                },
            })
        },
        [agentId, dropUnacceptedLocalSession, entityId, keepFailedSend, sessionId],
    )
    const followCommitRef = useRef<(revisionId: string) => void>(() => undefined)
    const conversation = useAgentConversation({
        entityId,
        sessionId,
        onCommittedRevision: ({revisionId}) => followCommitRef.current(revisionId),
        sharedReaderAdvertised: sharedReader,
        sharedReaderRunning: running,
        sharedReaderLivenessUpdatedAt: livenessUpdatedAt,
        restoreRefusedSend,
        onSendAccepted: () => markLocalSessionAccepted(sessionId),
        onSendFailed: sendFailed,
    })
    const canEditSecrets = useProjectPermission(projectId, "edit_secret")
    const store = useStore()
    const pinRevision = useSetAtom(selectedRevisionAtomFamily(sessionId))
    const {adoptRevision} = conversation
    const adoptSecretRevision = useCallback(
        (next: string) => {
            adoptRevision(next)
            pinRevision(next)
        },
        [adoptRevision, pinRevision],
    )
    // The agent committing itself in THIS session: follow it — pin the workspace and retarget the
    // next send — and drop the latest-revision caches, or the pane and the chip keep the revision
    // it replaced. A durable send learns it from the records reader; a `useChat` stream carries a
    // `data-committed-revision` part. The follower acts once per commit, and holds a commit that
    // lands while the tab is hidden until the tab is visible again. Commits made elsewhere (another
    // user, another session) never come through here: the top bar applies those.
    const applyCommitRef = useRef<(revisionId: string) => void>(() => undefined)
    applyCommitRef.current = (revisionId: string) => {
        invalidateAgentCommittedRevisionCache(agentId)
        if (revisionId === entityId) return
        // Unsaved edits in the config pane belong to the pinned revision. Switching now would drop
        // them, so the version pill offers the commit instead.
        if (hasUnsavedConfigEdits(store, entityId)) {
            store.set(heldCommitAtomFamily(sessionId), revisionId)
            return
        }
        adoptSecretRevision(revisionId)
    }
    const [commitFollower] = useState(() =>
        createCommitFollower({
            apply: (revisionId) => applyCommitRef.current(revisionId),
            isVisible: () => document.visibilityState === "visible",
        }),
    )
    followCommitRef.current = commitFollower.report
    useEffect(() => {
        const onVisibility = () => commitFollower.flush()
        document.addEventListener("visibilitychange", onVisibility)
        return () => document.removeEventListener("visibilitychange", onVisibility)
    }, [commitFollower])
    useEffect(() => {
        for (const revisionId of committedRevisionIds(conversation.messages))
            followCommitRef.current(revisionId)
    }, [conversation.messages])
    // A builder in this conversation saved another agent: that agent's open sessions check for it.
    useBuilderCommitChecks(conversation.messages)
    // From an effect: the host reads the messages without rendering this conversation again.
    const onMessagesChangedRef = useRef(onMessagesChanged)
    onMessagesChangedRef.current = onMessagesChanged
    useEffect(() => {
        onMessagesChangedRef.current?.(conversation.messages)
    }, [conversation.messages])
    // A stable reader, so the memoized turn rows do not render again on every streamed chunk.
    const messagesRef = useRef(conversation.messages)
    messagesRef.current = conversation.messages
    const accessoryRef = useRef(userMessageAccessory)
    accessoryRef.current = userMessageAccessory
    const hasAccessory = Boolean(userMessageAccessory)
    const readUserMessageAccessory = useMemo(
        () =>
            hasAccessory
                ? (messageId: string, firstShownId: string | undefined) => {
                      const messages = messagesRef.current
                      const index = messages.findIndex((m) => m.id === messageId)
                      if (index < 0) return null
                      const from = Math.max(
                          0,
                          messages.findIndex((m) => m.id === firstShownId),
                      )
                      const earlier = messages.slice(Math.min(from, index), index)
                      return accessoryRef.current?.(messages[index], earlier) ?? null
                  }
                : null,
        [hasAccessory],
    )

    // The connect-model gate — desktop parity. The engine deliberately leaves this to the skin
    // (`useAgentConversation` says so): a keyless project must be told to add a key BEFORE the
    // send, not shown a raw 422 after it. Blocks the composer, holds the parked task, and raises
    // the strip below.
    const modelKey = useAgentModelKeyStatus(entityId)
    const wallet = useWalletSummary(projectId, {poll: false})
    const hasCredits = wallet.data?.mode === "enforce" && (wallet.data.spendable_musd ?? 0) > 0
    // Wallet credits fund runs without a key, and an unanswered wallet is not "no credits".
    const walletPending = modelKey.gateActive && wallet.isLoading
    const modelBlocked = modelKey.gateActive && !hasCredits && !wallet.isLoading
    // The server's needs-setup check: a model item that needs setup turns Send off, not typing.
    // Subscribed here so the check starts with the screen's other requests.
    const modelSetup = useAgentModelSetup(entityId)
    const setupBlocked = modelSetup.blocked && !modelBlocked
    // Set up on the banner: the pane's Model view, the builder pane's "Add a provider", else the providers drawer.
    const modelProviders = useManageModelProviders()
    // The builder's Set up picks another model in its composer; with no model to pick, it goes on
    // to the providers to add one.
    const setUpProviders = modelProviders.setUp
    const setUpModel = useCallback(() => {
        const openPicker = builderChat ? modelPickerRef.current : null
        if (openPicker) openPicker()
        else setUpProviders()
    }, [builderChat, setUpProviders])
    // A new project's builder has no model until the web app commits the default one in the
    // background; a run sent before that lands carries no model and the gateway refuses it.
    const builderModelPending = useAtomValue(
        builderAgentModelPendingAtomFamily(builderChat ? entityId : ""),
    )
    // The strips stay hidden until the vault, the wallet and the needs-setup check answer, but the
    // parked task must NOT go out on that same unknown — see `pendingTaskPolicy`.
    const modelKeyLoading =
        modelKey.loading || walletPending || modelSetup.loading || builderModelPending

    // The wait for the vault, the wallet and the needs-setup check is bounded (`pendingTaskPolicy`).
    // This stays 0 while the wait is on and becomes the elapsed time when the deadline fires, which
    // is the render that releases the task.
    const modelKeyWaitStartRef = useRef<number | null>(null)
    const [modelKeyWaitedMs, setModelKeyWaitedMs] = useState(0)
    useEffect(() => {
        if (!modelKeyLoading) {
            modelKeyWaitStartRef.current = null
            setModelKeyWaitedMs(0)
            return
        }
        const startedAt = modelKeyWaitStartRef.current ?? Date.now()
        modelKeyWaitStartRef.current = startedAt
        const remaining = Math.max(0, MODEL_KEY_WAIT_LIMIT_MS - (Date.now() - startedAt))
        const timer = setTimeout(() => setModelKeyWaitedMs(Date.now() - startedAt), remaining)
        return () => clearTimeout(timer)
    }, [modelKeyLoading])

    // Editing borrows the composer: the row's text goes in, the draft it displaces is stashed.
    const {beginEdit, cancelEdit} = conversation
    const editQueued = useCallback(
        (message: QueuedMessage) => {
            const input = composerRef.current
            beginEdit(message.id, input?.getMarkdown() ?? "")
            input?.setMarkdown(message.text)
            input?.focus()
        },
        [beginEdit, composerRef],
    )
    const cancelQueuedEdit = useCallback(() => {
        const input = composerRef.current
        input?.setMarkdown(cancelEdit())
        input?.focus()
    }, [cancelEdit, composerRef])

    // One gate for every write on this screen.
    const locked = !canSend || Boolean(readOnly)
    // Access can go while a confirm dialog is open: late callbacks read the gate as it is now.
    const lockedRef = useRef(locked)
    lockedRef.current = locked
    // A screen that is gone (the chat was taken away) answers every late callback as locked.
    useEffect(() => {
        lockedRef.current = locked
        return () => {
            lockedRef.current = true
        }
    }, [locked])
    const disabled = conversation.isHydrating || modelBlocked || walletPending || locked
    // Landing on a session — a new one from `+` or the shortcut, or a switch to an existing one —
    // puts the caret in the composer, once it can take input. Not while the caret is already in
    // some other field: a self-commit remounts this screen mid-edit in the config pane.
    // Not in a side conversation (the builder chats, a pane session): its composer waits at rest,
    // and on a phone a focus there opens the keyboard over the page.
    const sideConversation = builderChat || role === "embedded"
    useEffect(() => {
        if (disabled || sideConversation) return
        const frame = requestAnimationFrame(() => {
            if (isTypingElsewhere(document.activeElement)) return
            composerRef.current?.focus()
        })
        return () => cancelAnimationFrame(frame)
    }, [disabled, sideConversation, sessionId, composerRef])

    // Keep Home tasks session-scoped until admission; failures require an explicit retry.
    const pendingTasks = useAtomValue(pendingTasksAtom)
    const pendingTask = pendingTasks[sessionId]
    const heldTaskText = pendingTask?.delivery === "sending" ? null : pendingTask?.text
    const sendPendingTask = useSetAtom(sendPendingTaskAtom)
    const failPendingTask = useSetAtom(failPendingTaskAtom)
    const pendingTaskError = pendingTask?.delivery === "failed"
    const {
        isHydrating,
        revalidate,
        send: sendToConversation,
        stop,
        voidPendingResume,
    } = conversation
    // Subscribed here so the build-kit overlay loads while the user types the first message.
    const buildKitReadyAtom = workflowBuildKitOverlayReadyAtomFamily(entityId)
    useAtomValue(buildKitReadyAtom)
    const firstTurn = conversation.messages.length === 0
    // A fresh session becomes real on the server only once this first message is admitted, which
    // can take seconds on a cold runner. Note it locally first, so the rail lists it now (#6776).
    // Every first send (composer, Home task, retry) comes through here, so it is also where the
    // first turn waits for the build kit.
    const send = useCallback(
        async (input: Parameters<typeof sendToConversation>[0]) => {
            if (isSessionFresh(sessionId)) {
                registerLocalSession({
                    sessionId,
                    projectId,
                    agentId: agentId ?? null,
                    name: input.text,
                })
            }
            if (firstTurn && !(await waitForBuildKit(store, buildKitReadyAtom))) {
                console.warn(
                    "[mobile chat] build-kit overlay not ready after 10s; sending without it",
                )
            }
            try {
                await sendToConversation(input)
            } catch (error) {
                // The durable path reports this through `onSendFailed` too; this covers the rest.
                sendFailed(
                    {text: input.text, executionText: input.executionText, fileParts: input.parts},
                    error,
                )
                throw error
            }
        },
        [
            agentId,
            buildKitReadyAtom,
            firstTurn,
            projectId,
            registerLocalSession,
            sendFailed,
            sendToConversation,
            sessionId,
            store,
        ],
    )
    // A result row's "Try again" sends a fixed message as the person, as the composer does.
    const changeResultHost = useMemo(
        () => ({
            readOnly: locked,
            // The composer's own gates: the row sends only when the composer could (and a run
            // read with no composer sends nothing).
            send:
                disabled || setupBlocked || hideComposer
                    ? undefined
                    : (text: string) => {
                          if (lockedRef.current) return
                          void send({text, executionText: beforeSend?.(text)}).catch(
                              () => undefined,
                          )
                      },
        }),
        [locked, disabled, setupBlocked, hideComposer, send, beforeSend],
    )
    // The replies card and the composer's Tab share one state: closing either closes both.
    const {host: suggestedReplyHost, composerSuggestedReply} = useSuggestedReplyHost()
    // The viewer's own missing "user" items. Optional: it never holds a message.
    const personalSetup = usePersonalSetupStep(sessionId, entityId)
    // A view with no composer (an automation run) has nothing to send, so the card stays away.
    const personalSetupOpen = personalSetup.open && !hideComposer && !readOnly && !accessPending
    useEffect(() => {
        if (!pendingTask || locked) return
        // A task abandoned on the wait bound still goes out by itself once the checks answer.
        const waitedOut = pendingTask.delivery === "failed" && Boolean(pendingTask.waitedOut)
        if (pendingTask.delivery && !waitedOut) return
        // Once the person sent a message, a late send would land after it: the retry stays theirs.
        if (waitedOut && (!firstTurn || conversation.sendInFlight)) return
        const decision = pendingTaskDecision({
            sessionId,
            sentFor: null,
            hydrating: isHydrating,
            modelKeyLoading,
            modelKeyWaitedMs,
            modelBlocked: modelBlocked || setupBlocked,
            waitedOut,
        })
        if (decision === "hold") return
        if (decision === "abandon") {
            failPendingTask(sessionId)
            return
        }
        void sendPendingTask({
            sessionId,
            retry: waitedOut,
            send: (task) =>
                send({text: task.text, executionText: task.executionText, parts: task.parts}),
        })
    }, [
        pendingTask,
        isHydrating,
        modelKeyLoading,
        modelKeyWaitedMs,
        modelBlocked,
        setupBlocked,
        send,
        sessionId,
        sendPendingTask,
        failPendingTask,
        locked,
        firstTurn,
        conversation.sendInFlight,
    ])

    const queryClient = useQueryClient()
    useEffect(() => {
        if (conversation.sharedSettledAt) {
            void queryClient.invalidateQueries({queryKey: livenessQueryKey(projectId)})
            // A turn from another device can settle between polls without `inputBusy` flipping.
            void queryClient.invalidateQueries({queryKey: walletSummaryKey(projectId)})
        }
    }, [conversation.sharedSettledAt, projectId, queryClient])
    const streamingHere = conversation.status === "submitted" || conversation.status === "streaming"
    // The chat reads the wallet unpolled, so a finished turn is what refreshes its balance.
    const turnRunning = streamingHere || conversation.inputBusy
    const turnWasRunningRef = useRef(turnRunning)
    useEffect(() => {
        if (turnWasRunningRef.current && !turnRunning)
            void queryClient.invalidateQueries({queryKey: walletSummaryKey(projectId)})
        turnWasRunningRef.current = turnRunning
    }, [turnRunning, projectId, queryClient])
    const remoteTurn = deriveMobileRemoteTurnPresentation({
        livenessRunning: running,
        livenessUpdatedAt,
        sharedSettledAt: conversation.sharedSettledAt,
        snapshotRunning: conversation.runningFromSnapshot,
        sharedReaderAdvertised: sharedReader,
        readerReady: conversation.readerReady,
        ownedContinuation: conversation.acceptedRunPending,
    })
    // `sendInFlight` covers the gap the other two cannot: the message has left the composer, and
    // neither `useChat` (the server-owned path never moves its status) nor liveness (a poll away)
    // knows yet. Without it the pulse arrived a runner accept plus a poll after the send (#6778).
    // `inputBusy`: the server's execution state, the same signal as the composer's ring.
    const showingTurnActivity =
        streamingHere ||
        conversation.sendInFlight ||
        conversation.inputBusy ||
        remoteTurn.showActivity
    const streamingHereRef = useRef(streamingHere)
    streamingHereRef.current = streamingHere
    const hitlPendingRef = useRef(conversation.hitlPending)
    hitlPendingRef.current = conversation.hitlPending
    const [stoppingHere, setStoppingHere] = useState(false)
    const stopWatchdogTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const awaitingServerStopRef = useRef(false)
    const expectedStopExecutionIdRef = useRef<string | undefined>(undefined)
    const retryStopRef = useRef(false)
    const stopSessionIdRef = useRef(sessionId)
    stopSessionIdRef.current = sessionId
    const serverStopping = isSessionTurnStopping({
        currentTurnId: sessionTurnId ?? latestTurnId(conversation.messages),
        stoppingTurnId,
    })
    const stopping =
        stoppingHere || serverStopping || (stopStateLoading && conversation.hitlPending)
    const settleParkedStop = useCallback(() => {
        if (stopWatchdogTimerRef.current) clearTimeout(stopWatchdogTimerRef.current)
        stopWatchdogTimerRef.current = null
        retryStopRef.current = false
        expectedStopExecutionIdRef.current = undefined
        // Server acceptance makes the local stop a render-only latch.
        stop()
        setStoppingHere(false)
    }, [stop])

    useEffect(() => {
        if (stopWatchdogTimerRef.current) clearTimeout(stopWatchdogTimerRef.current)
        stopWatchdogTimerRef.current = null
        retryStopRef.current = false
        expectedStopExecutionIdRef.current = undefined
        setStoppingHere(false)
    }, [sessionId])

    // Push invalidation folds cross-device changes into the guarded transcript.
    const {interactionChanged} = conversation
    const watch = useSessionWatch({
        sessionId,
        projectId,
        onRecordsChanged: revalidate,
        onInteractionChanged: interactionChanged,
        sharedReaderAdvertised: sharedReader,
    })
    // Poll slowly while a cross-device run cannot be watched live.
    useEffect(() => {
        if (watch.connected || !running) return
        const timer = setInterval(() => revalidate(), 7_500)
        return () => clearInterval(timer)
    }, [watch.connected, running, revalidate])
    useEffect(() => {
        if (streamingHere || !stopWatchdogTimerRef.current) return
        // A stop of a run not streamed here holds until the server marks it or the run ends.
        if (awaitingServerStopRef.current && !serverStopping && showingTurnActivity) return
        awaitingServerStopRef.current = false
        clearTimeout(stopWatchdogTimerRef.current)
        stopWatchdogTimerRef.current = null
        retryStopRef.current = false
        expectedStopExecutionIdRef.current = undefined
        setStoppingHere(false)
    }, [streamingHere, serverStopping, showingTurnActivity])
    useEffect(
        () => () => {
            if (stopWatchdogTimerRef.current) clearTimeout(stopWatchdogTimerRef.current)
        },
        [],
    )
    const stopResolutionRef = useRef<AbortController | null>(null)
    useEffect(
        () => () => {
            stopResolutionRef.current?.abort()
        },
        [sessionId],
    )

    // Composer Stop cancels on the server before changing local presentation.
    const stopHere = useCallback(() => {
        if (stopping) return
        // Fence a delayed approval release even when cancellation cannot be requested yet.
        voidPendingResume()
        if (!projectId || !sessionId) return
        setStoppingHere(true)
        const wasParked = !streamingHereRef.current && conversation.hitlPending
        const isRetry = retryStopRef.current
        const expectedExecutionId = isRetry
            ? expectedStopExecutionIdRef.current
            : getSessionTurnId(sessionId)
        retryStopRef.current = false
        let resolutionController: AbortController | null = null
        const cancel = async () => {
            let resolvedExecutionId = expectedExecutionId
            if (!isRetry && !resolvedExecutionId && streamingHereRef.current) {
                const controller = new AbortController()
                resolutionController = controller
                stopResolutionRef.current?.abort()
                stopResolutionRef.current = controller
                const resolution = await resolveStopExecution({
                    readExecutionId: () => getSessionTurnId(sessionId),
                    isRunActive: () => streamingHereRef.current,
                    signal: controller.signal,
                })
                if (stopResolutionRef.current === controller) stopResolutionRef.current = null
                if (resolution.status !== "resolved") return {resolution} as const
                resolvedExecutionId = resolution.executionId
            }
            expectedStopExecutionIdRef.current = resolvedExecutionId
            const outcome = await cancelSessionExecution({
                sessionId,
                projectId,
                expectedExecutionId: resolvedExecutionId,
            })
            return {outcome} as const
        }
        void cancel()
            .then((result) => {
                if ("resolution" in result && result.resolution) {
                    if (result.resolution.status === "settled") {
                        setStoppingHere(false)
                    } else if (result.resolution.status === "timed_out") {
                        setStoppingHere(false)
                        message.warning(tNow("chat.mobileLive.couldNotIdentifyRun"))
                    }
                    return
                }
                const {outcome} = result
                if (stopSessionIdRef.current !== sessionId) return
                if (outcome?.accepted) {
                    const action = cancelledStopAction({
                        parkedAtRequest: wasParked,
                        parkedAtResponse: !streamingHereRef.current && hitlPendingRef.current,
                        streaming: streamingHereRef.current,
                        retry: isRetry,
                        executionState: outcome.execution.state,
                    })
                    if (action === "settle-parked") {
                        settleParkedStop()
                        return
                    }
                    if (action === "settle-idle") {
                        setStoppingHere(false)
                        expectedStopExecutionIdRef.current = undefined
                        return
                    }
                    if (action === "abort-settled" || action === "abort-retry") {
                        stop()
                        setStoppingHere(false)
                        expectedStopExecutionIdRef.current = undefined
                        return
                    }
                    awaitingServerStopRef.current = action === "await-server"
                    stopWatchdogTimerRef.current = setTimeout(() => {
                        retryStopRef.current = true
                        stopWatchdogTimerRef.current = null
                        awaitingServerStopRef.current = false
                        setStoppingHere(false)
                    }, 30_000)
                    return
                }
                setStoppingHere(false)
                if (outcome && !outcome.conflict && outcome.execution.state === "idle") {
                    retryStopRef.current = false
                    expectedStopExecutionIdRef.current = undefined
                    return
                }
                if (outcome?.conflict) {
                    retryStopRef.current = false
                    expectedStopExecutionIdRef.current = undefined
                } else if (isRetry) {
                    retryStopRef.current = true
                }
                message.warning(
                    outcome?.conflict
                        ? tNow("chat.mobileLive.runAlreadyFinished")
                        : tNow("chat.mobileLive.couldNotStopRun"),
                )
            })
            .catch((error: unknown) => {
                if (stopResolutionRef.current === resolutionController) {
                    stopResolutionRef.current = null
                }
                if (stopSessionIdRef.current !== sessionId) return
                if (isRetry) retryStopRef.current = true
                setStoppingHere(false)
                message.warning(
                    error instanceof Error
                        ? error.message
                        : tNow("chat.mobileLive.couldNotStopRun"),
                )
            })
    }, [
        projectId,
        sessionId,
        stop,
        stopping,
        conversation.hitlPending,
        settleParkedStop,
        voidPendingResume,
    ])

    const interactionAvailability = getInteractionAvailability({
        stopped: conversation.stopped,
        stopping,
        streaming: streamingHere,
    })
    const pendingApprovals = useMemo(
        () =>
            getLivePendingApprovals(conversation.messages, {
                stopped: !interactionAvailability.approvals,
            }),
        [conversation.messages, interactionAvailability.approvals],
    )
    // The dock drops a gate as we answer it; `pendingApprovals` lags until the transcript catches up.
    const approvalsOpen = pendingApprovals.length > 0 && conversation.approvals.open
    // Steer keeps the detached resume dispatcher; plain approve/deny go through the engine.
    const steerActions = useApprovalActions({
        sessionId,
        projectId,
        pendingApprovalIds: useMemo(
            () => pendingApprovals.map((approval) => approval.approvalId),
            [pendingApprovals],
        ),
    })
    const approvalActions: ApprovalActions = useMemo(
        () => ({
            phase: conversation.approvals.recoverable
                ? "recoverable"
                : conversation.approvals.answered
                  ? "answered"
                  : conversation.approvals.responding
                    ? "resuming"
                    : conversation.approvals.errorText
                      ? "error"
                      : steerActions.phase,
            errorText: conversation.approvals.errorText ?? steerActions.errorText,
            respond: ({approved, message, approvalId}) => {
                if (locked) return
                if (message) {
                    steerActions.respond({approvalId, approved, message})
                    return
                }
                conversation.approvals.respond(approved)
            },
            approveAll: () => {
                if (!locked) conversation.approvals.approveAll()
            },
        }),
        [conversation.approvals, locked, steerActions],
    )

    // The auto-scroll effect keys on IDENTITY, so a fresh array every render would re-pin the
    // transcript on renders that changed nothing about it (a watch reconnect, a steer phase).
    // Memoized, it re-pins exactly when the turns actually change.
    const visibleTurns = useMemo(
        () => mergeAssistantRuns(conversation.turns.filter((turn) => !turn.hidden)),
        [conversation.turns],
    )
    // Keyed by session: a remount (a move to an agent page and back) puts the position back.
    // A run read without a composer opens at its answer, not at the end of it.
    const autoScroll = useTranscriptAutoScroll(
        visibleTurns,
        sessionId,
        hideComposer ? "answer" : "latest",
    )

    // Parked connect interactions → the dock above the composer owns their actions, so a paused
    // run can't scroll out of reach. Gated the same way desktop gates it.
    // Parked question forms → the docked card owns the questions and the answers; the transcript
    // rows are passive markers.
    const elicits = useElicitationDock({
        messages: conversation.messages,
        enabled: interactionAvailability.parkedDocks && !locked,
        approvalsPending: approvalsOpen,
        onOutput: conversation.sendToolOutput,
    })
    const connects = useConnectionDock({
        messages: conversation.messages,
        enabled: interactionAvailability.parkedDocks && !locked,
        approvalsPending: approvalsOpen,
        elicitationPending: elicits.open,
        onOutput: conversation.sendToolOutput,
    })
    // The stack's front card; a connect card is `connect:<toolCallId>`.
    const [dockFront, setDockFront] = useState<string | null>(null)
    const connectForward = connects.bringForward
    const bringConnectForward = useCallback(
        (toolCallId: string) => {
            connectForward(toolCallId)
            setDockFront(`connect:${toolCallId}`)
        },
        [connectForward],
    )
    const focusConnects = useMemo(
        () => ({...connects, bringForward: bringConnectForward}),
        [connects, bringConnectForward],
    )
    const onDockFront = useCallback(
        (key: string) => {
            setDockFront(key)
            if (key.startsWith("connect:")) connectForward(key.slice("connect:".length))
        },
        [connectForward],
    )
    const secrets = useSecretDock({
        messages: conversation.messages,
        enabled: interactionAvailability.parkedDocks && !locked,
        onOutput: conversation.sendToolOutput,
    })
    // Every dock the run can park on the user. A message typed over any of them answers it.
    const parkedDocks = [
        // A deny-with-note already answering the gate owns it; a second answer would race it.
        {
            open: approvalsOpen && steerActions.phase !== "resuming",
            dismiss: conversation.approvals.dismiss,
        },
        elicits,
        connects,
        secrets,
    ]
    // The docks know an ask is answered before `hitlPending` does; an ask with no dock stays a wait.
    const cardOpen = parkedDocks.some((dock) => dock.open)
    const answerInFlight =
        conversation.approvals.settledIds.size > 0 ||
        elicits.settlingIds.size > 0 ||
        connects.settlingIds.size > 0 ||
        secrets.settlingIds.size > 0
    // A message sent over open docks answers them: each settles as its own decline would, then
    // the message steers into the resumed run so the agent reads it next. Settled together: a
    // failure after one dock had gone would hand the text back with that request silently
    // cancelled. The steer waits on the dismissals, but its message shows now. `steer` rather
    // than `send`: the session has already run, so there is no registration to do.
    const steerOverDocks = async (input: Parameters<typeof conversation.steer>[0]) => {
        const open = parkedDocks.filter((dock) => dock.open)
        if (open.length === 0) return false
        const dismissed = Promise.all(open.map((dock) => dock.dismiss()))
        await conversation.steer(input, {after: dismissed})
        return true
    }
    const parkedOnUser = conversation.hitlPending && (cardOpen || !answerInFlight)
    const resumingAfterAnswer = conversation.hitlPending && !cardOpen && answerInFlight

    // Rewind: re-run the conversation from a turn. The hook only SCANS (it never opens dialogs),
    // so the warning about tools that already ran, and putting a rewound user message back into
    // the composer, are this surface's job — same division the desktop uses.
    const {rewind} = conversation
    const handleRewind = useCallback(
        (turn: TurnViewModel) => {
            const plan = rewind(turn.message)
            if (!plan) return
            const run = () => {
                // Access can go while the confirmation is open: the OK then writes nothing.
                if (lockedRef.current) return
                plan.confirm()
                if (plan.restoreText === undefined) return
                composerRef.current?.setMarkdown(plan.restoreText)
                requestAnimationFrame(() => composerRef.current?.focus())
            }
            if (plan.sideEffects.length === 0) {
                run()
                return
            }
            modal.confirm({
                title: tNow("chat.mobileLive.rewindTitle"),
                // Readable names ("Rename session"), not wire names ("mcp__agenta-tools__…").
                content: tNow("chat.mobileLive.rewindBody", {
                    tools: [
                        ...new Set(plan.sideEffects.map((name) => resolveToolDisplay(name).label)),
                    ].join(", "),
                }),
                okText: tNow("chat.mobileLive.rewindAnyway"),
                okButtonProps: {danger: true},
                cancelText: tNow("chat.mobileLive.cancel"),
                centered: true,
                onOk: run,
            })
        },
        [rewind, composerRef],
    )

    // The desktop's run-level shortcuts, with its guards — what makes Stop's `Escape` true here.
    const scrollerRef = autoScroll.ref
    // Read through a ref: `pendingApprovals` is rebuilt every streamed commit, so depending on it
    // would re-register the listener on the hot path.
    const shortcutRef = useRef({streamingHere, pendingApprovals, approvalActions, stopHere, locked})
    shortcutRef.current = {streamingHere, pendingApprovals, approvalActions, stopHere, locked}
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            const stopKey = e.key === "Escape" && !e.isComposing
            const approveKey = isAltChord(e) && e.code === "KeyG"
            if (!stopKey && !approveKey) return
            // Radix lets a cancelled Escape through and never touches Alt+G; the pane can hide us.
            if (e.defaultPrevented || isOverlayOpen()) return
            if (!isOnScreen(scrollerRef.current)) return
            // Two conversations can be on screen; a shortcut acts on the focused one only.
            if (!ownsShortcutAt(scrollerRef.current)) return
            const current = shortcutRef.current
            if (stopKey && current.streamingHere) {
                e.preventDefault()
                // `stopHere`, not the local abort: Escape must cancel the run on the server too.
                current.stopHere()
                return
            }
            // ONE gate, never "Approve all" — a mis-press must not grant a tool nobody read.
            // Someone who cannot send cannot approve either, by key no more than by tap.
            if (approveKey && !current.locked && current.pendingApprovals.length > 0) {
                e.preventDefault()
                current.approvalActions.respond({
                    approved: true,
                    approvalId: current.pendingApprovals[0].approvalId,
                })
            }
        }
        document.addEventListener("keydown", onKey)
        return () => document.removeEventListener("keydown", onKey)
    }, [scrollerRef])

    // Loaded and empty: a chat that still loads its messages is not new yet.
    const newChat = conversation.isEmpty && !conversation.isHydrating
    // "middle" splits the free space above the group and the footer; "top" gives it to the footer.
    const groupLayout = newChat ? newChatLayout : undefined

    let body
    if (conversation.isHydrating) {
        body = <ChatLoading />
    } else {
        body = (
            // The 16 px side inset sits outside the rail, so the messages are as wide as the
            // composer column.
            <div className="flex grow flex-col px-4">
                <ContentRail
                    ref={quoteRootRef}
                    className="relative flex grow flex-col gap-3 pt-6 pb-[calc(1rem+env(safe-area-inset-bottom))]"
                >
                    {/* A quote reply is sent by the composer: none without one. */}
                    {hideComposer ? null : (
                        <QuoteSelectionLayer rootRef={quoteRootRef} sessionId={sessionId} touch />
                    )}
                    {/* A held or failed Home task stays visible until accepted. */}
                    {heldTaskText ? (
                        <div className={`${mobileTurnRowClass} justify-end`}>
                            <ChatBubble
                                placement="end"
                                variant="filled"
                                className="min-w-0 max-w-[85%]"
                                classNames={{
                                    content: "min-w-0 max-w-full overflow-hidden text-body",
                                    body: "min-w-0 max-w-full overflow-hidden",
                                }}
                                content={
                                    <span className="whitespace-pre-wrap break-words">
                                        {heldTaskText}
                                    </span>
                                }
                            />
                        </div>
                    ) : null}
                    {conversation.isEmpty ? (
                        // The SAME card the desktop shows a conversation with no messages: who you are
                        // about to talk to. A blank session is not an error state.
                        <div
                            className={`${groupLayout === "middle" ? "mx-auto mt-auto" : groupLayout === "top" ? "mx-auto" : "m-auto"} w-full max-w-[420px]`}
                        >
                            {emptyState ?? <AgentIntroCard entityId={entityId} />}
                            {conversation.historyReadFailed ? (
                                <div className="mt-3 flex flex-col items-center gap-2">
                                    <p className="text-muted-foreground m-0 text-center text-meta">
                                        {t("chat.mobileLive.couldNotLoadEarlier")}
                                    </p>
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        onClick={conversation.retryHistory}
                                    >
                                        {t("chat.mobileLive.tryAgain")}
                                    </Button>
                                </div>
                            ) : null}
                        </div>
                    ) : null}
                    <ChangeResultHostContext.Provider value={changeResultHost}>
                        <SuggestedReplyHostContext.Provider value={suggestedReplyHost}>
                            <TranscriptTurns
                                turns={visibleTurns}
                                readUserMessageAccessory={readUserMessageAccessory}
                                scrollerRef={autoScroll.ref}
                                sessionId={sessionId}
                                remoteRunning={showingTurnActivity && !streamingHere}
                                waitingOnUser={parkedOnUser}
                                resuming={resumingAfterAnswer}
                                pending={showTrailingWorkingPulse(
                                    showingTurnActivity,
                                    visibleTurns,
                                )}
                                // A tool answer and a rewind both write: someone who cannot send here cannot
                                // answer a tool or re-run a turn (retry rides rewind) either.
                                onClientToolOutput={
                                    locked ? undefined : conversation.sendToolOutput
                                }
                                // Rewind puts the message back in the composer: none without one.
                                onRewind={locked || hideComposer ? undefined : handleRewind}
                                renderChildSession={renderChildSession}
                            />
                        </SuggestedReplyHostContext.Provider>
                    </ChangeResultHostContext.Provider>
                </ContentRail>
            </div>
        )
    }

    const secretFront = secrets.front
    // The stuck context divider marks the top edge; a fade there would wash it out.
    const edgeMask = hasAccessory ? withoutTopFade(autoScroll.edgeMask) : autoScroll.edgeMask
    // Wraps transcript AND dock: a parked "Connect to X below" row taps through to X's card.
    const scaffold = (
        <ConnectionFocusProvider connects={focusConnects}>
            <ScreenScaffold
                scrollRef={autoScroll.ref}
                onScroll={autoScroll.onScroll}
                embedded={parentOwnsShell}
                scrollClassName={
                    groupLayout === "middle"
                        ? "basis-auto"
                        : groupLayout === "top"
                          ? "grow-0 basis-auto"
                          : undefined
                }
                // Edge fades as a MASK, only where content is clipped — the Home list's rule, so
                // the first message reads crisp at the top and the bottom says there is more.
                scrollStyle={{maskImage: edgeMask, WebkitMaskImage: edgeMask}}
                footer={
                    <div className={groupLayout ? "relative flex grow flex-col" : "relative"}>
                        {/* Outside the stack: what you lined up stays in view while a gate is open. */}
                        {!locked && (conversation.queued.length > 0 || conversation.editingId) ? (
                            <div className="bg-background shrink-0 px-4 pt-3 pb-0">
                                <ContentRail>
                                    <QueuedMessagesDock
                                        queued={conversation.queued}
                                        held={conversation.hitlPending}
                                        onRemove={conversation.removeQueued}
                                        onSendNow={conversation.sendQueuedNow}
                                        sendNowBlocked={conversation.sendNowPending}
                                        // An edit borrows the composer: none without one.
                                        onEdit={hideComposer ? undefined : editQueued}
                                        onCancelEdit={cancelQueuedEdit}
                                        editingId={conversation.editingId}
                                        renderChildSession={renderChildSession}
                                        touch
                                    />
                                </ContentRail>
                            </div>
                        ) : null}
                        {conversation.connectionWarning ? (
                            // The same 16px frame as the docks, so the edges line up (ALIGN-01).
                            <div className="shrink-0 px-4 pt-3">
                                <ContentRail>
                                    <ConnectionWarningStrip
                                        message={conversation.connectionWarning}
                                    />
                                </ContentRail>
                            </div>
                        ) : null}
                        {/* One dock in front, the rest behind it as card edges (gates first). */}
                        <DockStack
                            front={dockFront}
                            onFrontChange={onDockFront}
                            docks={(
                                [
                                    approvalsOpen && {
                                        key: "approval",
                                        gate: true,
                                        peek: dockPeek(
                                            ShieldCheck,
                                            t("chat.mobileLive.peekApproval"),
                                        ),
                                        render: (front: boolean) => (
                                            <ApprovalDock
                                                approvals={pendingApprovals}
                                                actions={approvalActions}
                                                entityId={entityId}
                                                bottomMost={false}
                                                // On a phone the card owns the bottom edge while it waits (COMPACT-01).
                                                phoneBottomMost={
                                                    !locked && !hideComposer && !readOnly
                                                }
                                                readOnly={locked}
                                                readOnlyNote={readOnly?.approvalNote}
                                                // A card behind the stack never takes the keys.
                                                shortcuts={front}
                                            />
                                        ),
                                    },
                                    // Child sessions' approvals: each is answered in its child, by its rules.
                                    childApprovals.length > 0 && {
                                        key: "child-approvals",
                                        gate: true,
                                        peek: dockPeek(
                                            ShieldCheck,
                                            t("chat.mobileLive.peekChildApproval"),
                                        ),
                                        render: () => (
                                            // Bounded, so many children never push the composer off screen.
                                            <div className="ag-scroll-quiet max-h-[40dvh] min-h-0 overflow-y-auto">
                                                {childApprovals.map((child) => (
                                                    <ChildSessionApproval
                                                        key={child.sessionId}
                                                        sessionId={child.sessionId}
                                                        approvals={child.approvals}
                                                        projectId={projectId}
                                                        workspaceId={workspaceId}
                                                        bottomMost={false}
                                                    />
                                                ))}
                                            </div>
                                        ),
                                    },
                                    // Parked question forms, between approval and connect: the keyboard order.
                                    secretFront && {
                                        key: "secret",
                                        gate: true,
                                        peek: dockPeek(Key, t("chat.mobileLive.peekSecret")),
                                        render: () => (
                                            <div className="bg-background shrink-0 px-4 pt-3 pb-0">
                                                <ContentRail>
                                                    <SecretRequestDock
                                                        key={secretFront.toolCallId}
                                                        meta={secretFront}
                                                        revisionId={entityId}
                                                        onAdoptRevision={adoptSecretRevision}
                                                        canEditSecrets={canEditSecrets}
                                                        onOutput={secrets.settle}
                                                    />
                                                </ContentRail>
                                            </div>
                                        ),
                                    },
                                    elicits.open && {
                                        key: "elicit",
                                        gate: true,
                                        peek: dockPeek(Question, t("chat.mobileLive.peekQuestion")),
                                        render: () => (
                                            <div className="bg-background shrink-0 px-4 pt-3 pb-0">
                                                <ContentRail>
                                                    <ElicitationDock
                                                        elicits={elicits}
                                                        onOutput={elicits.settle}
                                                        touch
                                                    />
                                                </ContentRail>
                                            </div>
                                        ),
                                    },
                                    // Each parked connection is its own card in the stack.
                                    ...(connects.open ? connects.stack : []).map((meta) => ({
                                        key: `connect:${meta.toolCallId}`,
                                        gate: true,
                                        peek: <ConnectionPeek meta={meta} />,
                                        render: (front: boolean) => (
                                            <div className="bg-background shrink-0 px-4 pt-3 pb-0">
                                                <ContentRail>
                                                    <ConnectionDock
                                                        meta={meta}
                                                        onOutput={connects.settle}
                                                        // A card behind the stack never takes the keys.
                                                        shortcutsEnabled={
                                                            front && connects.shortcutsEnabled
                                                        }
                                                    />
                                                </ContentRail>
                                            </div>
                                        ),
                                    })),
                                    // The viewer's own accounts for this agent's "user" items.
                                    personalSetupOpen && {
                                        key: "personal",
                                        peek: dockPeek(UserCircle, t("chat.mobileLive.peekSetup")),
                                        render: () => (
                                            <div className="bg-background shrink-0 px-4 pt-3 pb-0">
                                                <ContentRail>
                                                    <PersonalAccountsCard
                                                        workflowId={personalSetup.workflowId}
                                                        items={personalSetup.items}
                                                        pendingKeys={personalSetup.pendingKeys}
                                                        onContinue={personalSetup.close}
                                                        onDismiss={personalSetup.close}
                                                    />
                                                </ContentRail>
                                            </div>
                                        ),
                                    },
                                ] as (StackedDock | false | null | undefined)[]
                            ).filter((dock): dock is StackedDock => Boolean(dock))}
                        />
                        {/* A new chat's quick actions sit above the banner, which stays next to the
                        composer it disables. */}
                        {newChat ? aboveComposer : null}
                        {/* Docked with the other strips, directly above the composer it disables —
                        the same place the desktop banner sits. */}
                        {hideComposer ? null : (
                            <div
                                className={cn(
                                    "shrink-0 px-4",
                                    // Under the builder's quick actions the composer has no top
                                    // padding on a desktop: the banner keeps 8 px.
                                    newChat &&
                                        Boolean(aboveComposer) &&
                                        "md:has-[[role=status]]:pb-2",
                                )}
                            >
                                <ContentRail>
                                    <ConnectModelStrip gateActive={modelBlocked} />
                                    {modelBlocked ? null : (
                                        <ModelSetupBanner
                                            revisionId={entityId}
                                            onSetUp={setUpModel}
                                        />
                                    )}
                                    {modelProviders.drawerOpen ? (
                                        <ProvidersDrawer
                                            open
                                            onClose={modelProviders.closeDrawer}
                                        />
                                    ) : null}
                                </ContentRail>
                            </div>
                        )}
                        {readOnly || hideComposer ? null : (
                            <div className="bg-background shrink-0 px-4">
                                <ContentRail>
                                    <CreditAlertStrip
                                        projectId={projectId}
                                        entityId={entityId}
                                        hidden={modelBlocked || setupBlocked}
                                        dockOpen={
                                            approvalsOpen ||
                                            childApprovals.length > 0 ||
                                            Boolean(secrets.front) ||
                                            elicits.open ||
                                            connects.open ||
                                            personalSetupOpen
                                        }
                                        onSwitchModel={() => modelPickerRef.current?.()}
                                    />
                                </ContentRail>
                            </div>
                        )}
                        {/* Failed Home tasks retain their original text and files for retry. */}
                        {pendingTaskError ? (
                            <PendingTaskError
                                failureReason={pendingTask?.failureReason}
                                filenames={pendingTask?.parts?.map(
                                    (part) => part.filename || t("chat.mobileComposer.attachment"),
                                )}
                                retryDisabled={
                                    locked ||
                                    isHydrating ||
                                    modelBlocked ||
                                    setupBlocked ||
                                    (modelKeyLoading && modelKeyWaitedMs < MODEL_KEY_WAIT_LIMIT_MS)
                                }
                                onRetry={() => {
                                    if (locked) return
                                    void sendPendingTask({
                                        sessionId,
                                        retry: true,
                                        send: (task) =>
                                            send({
                                                text: task.text,
                                                executionText: task.executionText,
                                                parts: task.parts,
                                            }),
                                    })
                                }}
                            />
                        ) : null}
                        {hideComposer ? null : readOnly ? (
                            <ReadOnlyComposerNotice text={readOnly.notice} />
                        ) : (
                            <Composer
                                // A new chat's group: 16 px under the intro, and the quick actions
                                // 12 px under the box, 14 px on a phone.
                                className={cn(
                                    groupLayout && Boolean(belowComposer) && "pt-0 pb-3.5 md:pb-3",
                                    // Kept mounted (the draft stays); the approval card has the edge.
                                    approvalsOpen && !locked && "max-sm:hidden",
                                )}
                                entityId={entityId}
                                sessionId={sessionId}
                                agentName={builderChat ? undefined : agentName}
                                attachments={attachments}
                                onRefusedOverDraft={({text, parts}) =>
                                    conversation.keepRefusedSend({text, fileParts: parts})
                                }
                                onSend={async ({text, parts, stagedFiles}) => {
                                    if (locked) return
                                    setStoppingHere(false)
                                    // An open edit rewrites its held message instead of sending. The
                                    // input clears on submit, so the displaced draft goes back after.
                                    if (!conversation.editingId) {
                                        const input = {
                                            text,
                                            parts,
                                            stagedFiles,
                                            executionText: beforeSend?.(text.trim()),
                                        }
                                        if (await steerOverDocks(input)) return
                                        await send(input)
                                        return
                                    }
                                    const draft = await conversation.commitEdit({
                                        text,
                                        fileParts: parts,
                                    })
                                    if (draft)
                                        requestAnimationFrame(() =>
                                            composerRef.current?.setMarkdown(draft),
                                        )
                                }}
                                onSteer={async ({text, parts, stagedFiles}) => {
                                    if (locked) return
                                    const input = {
                                        text,
                                        parts,
                                        stagedFiles,
                                        executionText: beforeSend?.(text.trim()),
                                    }
                                    if (await steerOverDocks(input)) return
                                    await conversation.steer(input)
                                }}
                                disabled={disabled}
                                sendDisabled={setupBlocked}
                                placeholder={
                                    modelBlocked
                                        ? t("chat.mobileComposer.connectModelPlaceholder")
                                        : setupBlocked
                                          ? modelSetupPlaceholder()
                                          : composerPlaceholder
                                }
                                hasTurns={!conversation.isEmpty}
                                // A gated composer keeps its setup placeholder.
                                suggestedReply={
                                    modelBlocked || setupBlocked ? null : composerSuggestedReply
                                }
                                waitingOnUser={parkedOnUser}
                                streaming={shouldShowStopControl({
                                    busy: streamingHere,
                                    hitlPending: conversation.hitlPending,
                                })}
                                stopping={stopping}
                                onStop={stopHere}
                                inputBusy={conversation.inputBusy}
                                inputRef={composerRef}
                                modelPickerRef={modelPickerRef}
                                headerExtra={composerHeaderExtra}
                                hideSlashCommands={hideSlashCommands}
                                slashSections={slashSections}
                                // The builder has no Model view to fix its model in: its
                                // composer keeps the picker when the model needs setup.
                                modelButtonHidden={modelBlocked || (setupBlocked && !builderChat)}
                                // Same gate the rail's `+` uses: starting one needs an agent.
                                onNewSession={
                                    agentId ? () => startBlankSession(agentId) : undefined
                                }
                            />
                        )}
                        {/* On the composer's column, in a pane or across a full page. */}
                        {belowComposer ? <ContentRail>{belowComposer}</ContentRail> : null}
                        {newChat && newChatFooter ? (
                            <ContentRail className="mt-auto">{newChatFooter}</ContentRail>
                        ) : null}
                    </div>
                }
            >
                {body}
            </ScreenScaffold>
        </ConnectionFocusProvider>
    )

    // Marks this conversation for the focus rule of its shortcuts and its approval card. Every rail
    // inside takes the canvas column: 720 px in a session, 780 px on the builder page.
    const rootedScaffold = (
        <ContentRailCapContext.Provider value="max-w-content-md">
            <ConversationRoot>{scaffold}</ConversationRoot>
        </ContentRailCapContext.Provider>
    )

    // The workspace owns the shell and the pane geometry.
    return parentOwnsShell ? (
        rootedScaffold
    ) : (
        <AppShell workspaceId={workspaceId} projectId={projectId}>
            {rootedScaffold}
        </AppShell>
    )
}
