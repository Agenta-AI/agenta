// @vitest-environment jsdom
/**
 * Two conversations on one screen: the session's own ("page") and the builder chat ("embedded").
 * A run or approval shortcut acts on the focused conversation only, and on the page conversation
 * when the focus is in neither (design D6). The role is a context value, so a role change
 * keeps the same mount: the composer and the scroller are the same nodes with the same state.
 *
 * The engine is a stub per session id; the screen under test is the real `LiveConversation`.
 */
import {act, type ReactNode} from "react"

import type * as workflow from "@agenta/entities/workflow"
import {createStore, Provider} from "jotai"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

const calls = vi.hoisted(() => ({
    approve: vi.fn<(sessionId: string) => void>(),
    stop: vi.fn<(sessionId: string) => void>(),
}))

vi.mock("@agenta/entities/secret", async (importOriginal) => {
    const {atom} = await import("jotai")
    return {
        ...(await importOriginal<object>()),
        personalAccountsAccessAtom: atom("on"),
    }
})
vi.mock("@agenta/entity-ui/secret", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    secretAttachView: {},
}))
vi.mock("@agenta/ui/view-stack", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    useViewOpener: () => ({open: vi.fn(), dialog: null}),
}))
vi.mock("@agenta/chat/dock", async () =>
    (await import("./helpers/dockModuleMock")).dockModuleMock(),
)
vi.mock("@agenta/chat/hooks", () => ({
    useAgentConversation: ({sessionId}: {sessionId: string}) => ({
        messages: [],
        turns: [{id: "t1", hidden: false, isUser: false, message: {}, status: {}}],
        isHydrating: false,
        isEmpty: false,
        queued: [],
        editingId: null,
        hitlPending: false,
        stopped: false,
        status: "streaming",
        sendInFlight: false,
        approvals: {
            approvals: [],
            settledIds: new Set(),
            dismissedIds: new Set(),
            respondOne: () => calls.approve(sessionId),
            respondAll: vi.fn(),
            dismiss: vi.fn(),
        },
        sendToolOutput: vi.fn(),
        removeQueued: vi.fn(),
        sendQueuedNow: vi.fn(),
        sendNowPending: false,
        adoptRevision: vi.fn(),
        beginEdit: vi.fn(),
        cancelEdit: vi.fn(() => ""),
        revalidate: vi.fn(),
        send: vi.fn(),
        stop: vi.fn(),
        // The first thing a Stop does, before any request.
        voidPendingResume: () => calls.stop(sessionId),
        interactionChanged: vi.fn(),
        rewind: vi.fn(),
        steer: vi.fn(),
        failedSends: [],
        takeFailedSend: vi.fn(),
        commitEdit: vi.fn(),
        inputBusy: false,
        retryHistory: vi.fn(),
    }),
    useAgentModelKeyStatus: () => ({gateActive: false, loading: false}),
    useAgentSkillNames: () => new Set<string>(),
    useAgentModelSetup: () => ({blocked: false, loading: false, canFix: false}),
    useElicitationDock: () => ({open: false, queue: [], settlingIds: new Set(), dismiss: vi.fn()}),
    useConnectionDock: () => ({
        open: false,
        requests: [],
        settlingIds: new Set(),
        dismiss: vi.fn(),
    }),
    useSecretDock: () => ({open: false, requests: [], settlingIds: new Set(), dismiss: vi.fn()}),
    partsToStagedFiles: () => [],
    useComposerAttachments: () => ({
        files: [],
        restoreAttachments: vi.fn(),
        setRejections: vi.fn(),
    }),
}))
vi.mock("@agenta/chat/components", () => ({
    QuoteReplyBox: () => null,
    ModelSetupBanner: () => null,
    ConnectionFocusProvider: ({children}: {children: ReactNode}) => children,
    QueuedMessagesDock: () => null,
}))
vi.mock("@agenta/chat/model", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    IDLE_RUN: {kind: "idle"},
    isRunOpen: () => false,
    mergeAssistantRuns: (turns: unknown[]) => turns,
    deriveRemoteTurnPresentation: () => ({showActivity: false}),
    getInteractionAvailability: () => ({approvals: true, parkedDocks: false}),
    getLivePendingApprovals: () => [{approvalId: "gate-1", toolName: "send_email"}],
    isSessionTurnStopping: () => false,
}))
vi.mock("@agenta/chat/skin", () => ({resolveToolDisplay: (name: string) => ({label: name})}))
vi.mock("@agenta/chat/assets", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    latestTurnId: () => null,
    // Never settles: the stop under test is the call that starts it.
    resolveStopExecution: () => new Promise(() => undefined),
    shouldShowStopControl: () => true,
}))
vi.mock("@agenta/chat/state", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    getSessionTurnId: () => undefined,
}))
vi.mock("@agenta/entities/session", async (importOriginal) => {
    const {atom} = await import("jotai")
    return {
        ...(await importOriginal<object>()),
        cancelSessionExecution: vi.fn(),
        dropUnacceptedLocalSessionAtom: atom(null, () => undefined),
        markLocalSessionAcceptedAtom: atom(null, () => undefined),
        registerLocalSessionAtom: atom(null, () => undefined),
        isSessionFresh: () => false,
    }
})
vi.mock("@agenta/entities/workflow", async (importOriginal) => {
    const {atom} = await import("jotai")
    const ready = atom(true)
    const notPending = atom(false)
    const name = atom("Support triage")
    const real = await importOriginal<typeof workflow>()
    return {
        ...real,
        invalidateAgentCommittedRevisionCache: vi.fn(),
        builderAgentModelPendingAtomFamily: () => notPending,
        workflowBuildKitOverlayReadyAtomFamily: () => ready,
        workflowMolecule: {
            ...real.workflowMolecule,
            selectors: {
                ...real.workflowMolecule.selectors,
                artifactName: () => name,
                artifactShared: () => ready,
            },
        },
    }
})
vi.mock("@agenta/entity-ui/agent", () => ({AgentIntroCard: () => null}))
vi.mock("@agenta/entity-ui/needs-setup", () => ({modelSetupPlaceholder: () => ""}))
vi.mock("@agenta/shared/utils", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    isOnScreen: () => true,
    isOverlayOpen: () => false,
}))
vi.mock("@agenta/ui/app-message", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    message: {warning: vi.fn()},
    modal: {},
}))
vi.mock("@agenta/editor/quote-selection", () => ({
    QuoteSelectionLayer: () => null,
    useStagedQuotes: () => [],
}))
vi.mock("@agenta/ui/ui", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    Button: () => null,
}))
vi.mock("@tanstack/react-query", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    useQueryClient: () => ({invalidateQueries: vi.fn()}),
}))
vi.mock("@/components/ContentRail", async () => {
    const {forwardRef} = await import("react")
    return {
        ContentRail: forwardRef<HTMLDivElement, {children?: ReactNode}>(({children}, ref) => (
            <div ref={ref}>{children}</div>
        )),
    }
})
vi.mock("@/components/ScreenScaffold", () => ({
    ScreenScaffold: ({
        children,
        footer,
        scrollRef,
    }: {
        children: ReactNode
        footer?: ReactNode
        scrollRef?: React.Ref<HTMLDivElement>
    }) => (
        <div data-testid="scroller" ref={scrollRef}>
            {children}
            {footer}
        </div>
    ),
}))
vi.mock("@/features/context/useProjectPermission", () => ({useProjectPermission: () => true}))
vi.mock("@/features/home/pendingTask", async (importOriginal) => {
    const {atom} = await import("jotai")
    return {
        ...(await importOriginal<object>()),
        pendingTasksAtom: atom({}),
        sendPendingTaskAtom: atom(null, () => undefined),
        failPendingTaskAtom: atom(null, () => undefined),
        keepFailedSendAtom: atom(null, () => undefined),
    }
})
vi.mock("@/features/nav/AppShell", () => ({
    AppShell: ({children}: {children: ReactNode}) => children,
}))
vi.mock("@/features/sessions/useLivenessPoll", () => ({
    livenessQueryKey: () => ["liveness"],
    useLivenessUpdatedAt: () => 0,
}))
vi.mock("@/features/wallet/useWalletSummary", () => ({
    useWalletSummary: () => ({data: undefined, isLoading: false}),
    walletSummaryKey: (projectId: string) => ["wallet", "summary", projectId],
}))
vi.mock("@agenta/chat/transcript", () => import("../support/transcriptStub"))
vi.mock("@/features/chat/transcriptParts", () => ({TRANSCRIPT_PARTS: {}}))
vi.mock("@/features/chat/useOpenMcpServers", () => ({useOpenMcpServers: () => undefined}))
vi.mock("@/features/chat/buildKitWait", () => ({waitForBuildKit: async () => true}))
vi.mock("@/features/chat/hasUnsavedConfigEdits", () => ({hasUnsavedConfigEdits: () => false}))
vi.mock("@/features/chat/states/ChatStates", () => ({ChatLoading: () => null}))
vi.mock("@/features/chat/ConnectModelStrip", () => ({ConnectModelStrip: () => null}))
vi.mock("@/features/wallet/CreditAlertStrip", () => ({CreditAlertStrip: () => null}))
vi.mock("@/features/chat/useOpenModelSetup", () => ({useOpenModelSetup: () => vi.fn()}))
// A stand-in composer with a real field, so the focus can sit in a conversation. Escape is the
// real composer's: the same hook, with the stop and the owner rule the real composer passes.
vi.mock("@/features/chat/Composer", async () => {
    const {useRef} = await import("react")
    // The hook's own file: the hooks entry is replaced below.
    const {useStopShortcut} =
        await import("../../../packages/agenta-chat/src/hooks/useStopShortcut")
    const {ownsShortcutAt} = await import("@/features/chat/conversationFocus")
    return {
        Composer: ({sessionId, onStop}: {sessionId: string; onStop?: () => void}) => {
            const rootRef = useRef<HTMLDivElement>(null)
            useStopShortcut({rootRef, streaming: true, onStop, owns: ownsShortcutAt})
            return (
                <div ref={rootRef}>
                    <textarea data-testid={`composer-${sessionId}`} />
                </div>
            )
        },
    }
})
vi.mock("@/features/chat/useApprovalActions", () => ({
    useApprovalActions: () => ({phase: "idle", errorText: null, respond: vi.fn()}),
}))
vi.mock("@/features/chat/useSessionWatch", () => ({useSessionWatch: () => ({connected: true})}))
// No child session waits here; the child cards have their own test.
vi.mock("@/features/chat/useChildApprovals", () => ({useChildApprovals: () => []}))
vi.mock("@/features/chat/ChildApprovalDock", () => ({ChildApprovalDock: () => null}))
// The builder follow reads `@agenta/playground/state`; it has its own test.
vi.mock("@/features/builder/useBuilderCommitChecks", () => ({
    useBuilderCommitChecks: () => undefined,
}))
vi.mock("@/features/chat/useStartBlankSession", () => ({useStartBlankSession: () => vi.fn()}))
// The scroll memory has its own test; here the scroller only has to be a node that stays.

import {type ConversationRole, ConversationRoleContext} from "@/features/chat/conversationRole"
import {LiveConversation} from "@/features/chat/LiveConversation"
;(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT: boolean}).IS_REACT_ACT_ENVIRONMENT =
    true

let host: HTMLDivElement
let root: Root
const store = createStore()

beforeEach(() => {
    calls.approve.mockReset()
    calls.stop.mockReset()
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
})

afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
})

const Conversation = ({sessionId, role}: {sessionId: string; role: ConversationRole}) => (
    // The container gives the role; no key names it.
    <ConversationRoleContext.Provider value={role}>
        <LiveConversation
            key={sessionId}
            parentOwnsShell
            entityId="rev-1"
            sessionId={sessionId}
            projectId="proj-1"
            workspaceId="ws-1"
            running
            stopStateLoading={false}
            sharedReader={false}
            agentId="agent-1"
        />
    </ConversationRoleContext.Provider>
)

const renderBoth = () =>
    act(async () =>
        root.render(
            <Provider store={store}>
                <Conversation sessionId="page-session" role="page" />
                <Conversation sessionId="builder-chat" role="embedded" />
            </Provider>,
        ),
    )

const byId = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const focusIn = (id: string | null) =>
    act(async () => {
        if (id) byId(id)?.focus()
        else (document.activeElement as HTMLElement | null)?.blur()
    })
const press = (init: KeyboardEventInit) =>
    act(async () => {
        ;(document.activeElement ?? document).dispatchEvent(
            new KeyboardEvent("keydown", {bubbles: true, cancelable: true, ...init}),
        )
    })
const escape = () => press({key: "Escape"})

describe("run shortcuts with two conversations on screen", () => {
    it("Escape stops only the builder run while the focus is in the builder composer", async () => {
        await renderBoth()
        await focusIn("composer-builder-chat")
        await escape()
        expect(calls.stop.mock.calls).toEqual([["builder-chat"]])
    })

    it("Escape stops only the page run while the focus is in the page conversation", async () => {
        await renderBoth()
        await focusIn("composer-page-session")
        await escape()
        expect(calls.stop.mock.calls).toEqual([["page-session"]])
    })

    it("with the focus in neither conversation, the page conversation owns the keys", async () => {
        await renderBoth()
        await focusIn(null)
        await escape()
        expect(calls.stop.mock.calls).toEqual([["page-session"]])
    })
})

describe("a role change", () => {
    const renderOne = (role: ConversationRole) =>
        act(async () =>
            root.render(
                <Provider store={store}>
                    <Conversation sessionId="builder-chat" role={role} />
                </Provider>,
            ),
        )

    it("keeps the mount, so the composer text and the scroll position stay", async () => {
        await renderOne("embedded")
        const composer = byId("composer-builder-chat")
        const scroller = byId("scroller")

        await renderOne("page")

        // The same nodes: nothing remounted, so the composer and the scroller keep their state.
        expect(byId("composer-builder-chat")).toBe(composer)
        expect(byId("scroller")).toBe(scroller)
        expect(
            host.querySelector("[data-conversation-role]")?.getAttribute("data-conversation-role"),
        ).toBe("page")
    })

    it("moves the shortcuts with the role", async () => {
        await renderOne("embedded")
        // Focus in neither: an embedded conversation does not take the key.
        await focusIn(null)
        await escape()
        expect(calls.stop).not.toHaveBeenCalled()

        await renderOne("page")
        await escape()
        expect(calls.stop.mock.calls).toEqual([["builder-chat"]])
    })
})
