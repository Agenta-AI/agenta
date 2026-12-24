// @vitest-environment jsdom
/**
 * A message that was not sent stays in the chat with its reason, and the person sends it again or
 * takes it back to the composer. The engine is a stub; the screen is the real `LiveConversation`.
 */
import {act, type ReactNode} from "react"

import {createStore, Provider} from "jotai"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

const engine = vi.hoisted(() => ({
    failedSends: [] as {id: string; text: string; executionText?: string; reason: string}[],
    take: vi.fn(),
    send: vi.fn(() => Promise.resolve()),
    dropLocalSession: vi.fn(),
    setMarkdown: vi.fn(),
    sendInFlight: false,
    checksLoading: false,
    pending: [] as {approvalId: string}[],
    mustQueue: vi.fn(() => false),
    dismiss: vi.fn(() => Promise.resolve()),
    steer: vi.fn(() => Promise.resolve()),
    compose: null as ((message: {text: string; parts: never[]}) => Promise<void>) | null,
}))
const dialog = vi.hoisted(() => ({confirm: vi.fn()}))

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
    useViewOpener: () => ({open: vi.fn(), drawer: null}),
}))
vi.mock("@agenta/chat/dock", async () =>
    (await import("./helpers/dockModuleMock")).dockModuleMock(),
)
vi.mock("@agenta/chat/hooks", () => ({
    useAgentConversation: () => {
        return {
            messages: [],
            turns: [],
            isHydrating: false,
            isEmpty: true,
            queued: [],
            editingId: null,
            hitlPending: false,
            stopped: false,
            status: "ready",
            sendInFlight: engine.sendInFlight,
            approvals: {
                approvals: [],
                settledIds: new Set(),
                dismissedIds: new Set(),
                respondOne: vi.fn(),
                respondAll: vi.fn(),
                dismiss: engine.dismiss,
                mustQueue: engine.mustQueue,
            },
            sendToolOutput: vi.fn(),
            removeQueued: vi.fn(),
            sendQueuedNow: vi.fn(),
            sendNowPending: false,
            adoptRevision: vi.fn(),
            beginEdit: vi.fn(),
            cancelEdit: vi.fn(() => ""),
            revalidate: vi.fn(),
            send: engine.send,
            stop: vi.fn(),
            voidPendingResume: vi.fn(),
            interactionChanged: vi.fn(),
            rewind: vi.fn(),
            steer: engine.steer,
            failedSends: engine.failedSends,
            takeFailedSend: engine.take,
            commitEdit: vi.fn(),
            inputBusy: false,
            retryHistory: vi.fn(),
        }
    },
    useAgentModelKeyStatus: () => ({gateActive: false, loading: engine.checksLoading}),
    useAgentSkillNames: () => new Set<string>(),
    useAgentModelSetup: () => ({blocked: false, loading: false, canFix: false}),
    useElicitationDock: () => ({
        open: false,
        queue: [],
        settlingIds: new Set(),
        settle: vi.fn(),
        dismiss: vi.fn(),
    }),
    useConnectionDock: () => ({
        open: false,
        requests: [],
        settlingIds: new Set(),
        settle: vi.fn(),
        dismiss: vi.fn(),
    }),
    useSecretDock: () => ({
        open: false,
        requests: [],
        settlingIds: new Set(),
        settle: vi.fn(),
        dismiss: vi.fn(),
    }),
    partsToStagedFiles: () => [],
    useComposerAttachments: () => ({restoreAttachments: vi.fn(), setRejections: vi.fn()}),
}))

vi.mock("@agenta/chat/components", () => ({
    QuoteReplyBox: () => null,
    ModelSetupBanner: () => null,
    ConnectionFocusProvider: ({children}: {children: ReactNode}) => children,
    QueuedMessagesDock: ({
        onRemove,
        onSendNow,
    }: {
        onRemove: (id: string) => void
        onSendNow?: (id: string) => void
    }) => (
        <div data-testid="queued-dock">
            <button data-testid="queued-send" onClick={() => onSendNow?.("q1")} />
            <button data-testid="queued-remove" onClick={() => onRemove("q1")} />
        </div>
    ),
}))

vi.mock("@agenta/chat/model", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    IDLE_RUN: {kind: "idle"},
    isRunOpen: () => false,
    mergeAssistantRuns: (turns: unknown[]) => turns,
    getInteractionAvailability: () => ({approvals: true, parkedDocks: true}),
    getLivePendingApprovals: () => engine.pending,
    isSessionTurnStopping: () => false,
    deriveRemoteTurnPresentation: () => ({showActivity: false}),
}))
vi.mock("@agenta/chat/skin", () => ({resolveToolDisplay: (name: string) => ({label: name})}))
vi.mock("@agenta/chat/assets", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    latestTurnId: () => null,
    resolveStopExecution: vi.fn(),
    shouldShowStopControl: () => false,
}))
vi.mock("@agenta/chat/state", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    getSessionTurnId: () => null,
    runKey: () => "",
}))
vi.mock("@agenta/entities/session", async (importOriginal) => {
    const {atom} = await import("jotai")
    return {
        ...(await importOriginal<object>()),
        cancelSessionExecution: vi.fn(),
        dropUnacceptedLocalSessionAtom: atom(null, (_get, _set, sessionId: string) =>
            engine.dropLocalSession(sessionId),
        ),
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
    return {
        ...(await importOriginal<object>()),
        invalidateAgentCommittedRevisionCache: vi.fn(),
        builderAgentModelPendingAtomFamily: () => notPending,
        workflowBuildKitOverlayReadyAtomFamily: () => ready,
        workflowMolecule: {selectors: {artifactName: () => name, artifactShared: () => ready}},
    }
})
vi.mock("@agenta/entity-ui/agent", () => ({AgentIntroCard: () => null}))
vi.mock("@agenta/shared/utils", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    isOnScreen: () => true,
    isOverlayOpen: () => false,
}))
vi.mock("@agenta/ui/app-message", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    message: {warning: vi.fn()},
    modal: dialog,
}))
vi.mock("@agenta/editor/quote-selection", () => ({QuoteSelectionLayer: () => null}))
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
        <div ref={scrollRef}>
            {children}
            {footer}
        </div>
    ),
}))
vi.mock("@/features/context/useProjectPermission", () => ({useProjectPermission: () => true}))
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
vi.mock("@/features/chat/steer", () => ({isSteerEnabled: () => true}))
vi.mock("@/features/chat/states/ChatStates", () => ({ChatLoading: () => null}))
vi.mock("@/features/chat/ConnectModelStrip", () => ({ConnectModelStrip: () => null}))
vi.mock("@/features/wallet/CreditAlertStrip", () => ({CreditAlertStrip: () => null}))
vi.mock("@/features/chat/useOpenModelSetup", () => ({useOpenModelSetup: () => vi.fn()}))
vi.mock("@/features/chat/setupFailureRefresh", () => ({refreshOnSetupFailure: () => undefined}))
vi.mock("@/features/chat/Composer", () => ({
    Composer: ({
        inputRef,
        onSend,
    }: {
        inputRef: {current: unknown}
        onSend: NonNullable<typeof engine.compose>
    }) => {
        engine.compose = onSend
        inputRef.current = {
            getMarkdown: () => "a draft",
            setMarkdown: engine.setMarkdown,
            focus: () => undefined,
        }
        return null
    },
}))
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

import {LiveConversation} from "@/features/chat/LiveConversation"
import {stashPendingTaskAtom} from "@/features/home/pendingTask"
;(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT: boolean}).IS_REACT_ACT_ENVIRONMENT =
    true

let host: HTMLDivElement
let root: Root
let store: ReturnType<typeof createStore>

beforeEach(() => {
    vi.clearAllMocks()
    const failed = {id: "m1", text: "hello", executionText: "context, hello", reason: "No credits."}
    engine.failedSends = [failed]
    engine.sendInFlight = false
    engine.checksLoading = false
    engine.pending = []
    engine.mustQueue.mockReturnValue(false)
    engine.take.mockReturnValue(failed)
    store = createStore()
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
})

afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
})

const render = async (props: {canSend?: boolean} = {}) => {
    await act(async () =>
        root.render(
            <Provider store={store}>
                <LiveConversation
                    parentOwnsShell
                    entityId="rev-1"
                    sessionId="session-1"
                    projectId="proj-1"
                    workspaceId="ws-1"
                    running={false}
                    stopStateLoading={false}
                    sharedReader={false}
                    agentId="agent-1"
                    {...props}
                />
            </Provider>,
        ),
    )
}

const press = (id: string) =>
    act(async () => host.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)?.click())

describe("a message that was not sent", () => {
    it("stays in the chat with its reason", async () => {
        await render()
        expect(host.querySelector('[data-testid="not-sent"]')?.textContent).toBe("helloNo credits.")
    })

    it("sends again the text the model read the first time", async () => {
        await render()
        await press("task-retry")
        expect(engine.take).toHaveBeenCalledWith("m1")
        expect(engine.send).toHaveBeenCalledWith({
            text: "hello",
            executionText: "context, hello",
            parts: undefined,
        })
    })

    it("goes back over the draft in the composer, and a session of nothing else leaves the list", async () => {
        await render()
        await press("task-edit")
        expect(engine.setMarkdown).toHaveBeenCalledWith("hello\n\na draft")
        expect(engine.dropLocalSession).toHaveBeenCalledWith("session-1")
    })

    it("offers nothing to a person who can no longer send", async () => {
        await render({canSend: false})
        expect(host.querySelector('[data-testid="task-edit"]')).toBeNull()
        expect(
            host.querySelector('[data-testid="task-retry"]')?.getAttribute("data-disabled"),
        ).toBe("true")
    })
})

describe("a message over an open approval", () => {
    const sendOver = async (mustQueue: boolean) => {
        engine.pending = [{approvalId: "g1"}]
        engine.mustQueue.mockReturnValue(mustQueue)
        await render()
        await act(async () => engine.compose?.({text: "go on", parts: []}))
        expect(engine.dismiss).toHaveBeenCalledOnce()
    }

    it("queues after the denial when an approved action waits: a steer would cancel its run", async () => {
        await sendOver(true)
        expect(engine.send).toHaveBeenCalledWith(expect.objectContaining({text: "go on"}), {
            after: expect.any(Promise),
        })
        expect(engine.steer).not.toHaveBeenCalled()
    })

    it("steers when the message denies the request", async () => {
        await sendOver(false)
        expect(engine.steer).toHaveBeenCalledOnce()
        expect(engine.send).not.toHaveBeenCalled()
    })
})

describe("a message from Home while the model checks load", () => {
    const task = {agentId: "agent-1", text: "from Home"}
    const waiting = async () => {
        engine.failedSends = []
        engine.checksLoading = true
        store.set(stashPendingTaskAtom, {sessionId: "session-1", task})
        await render()
    }

    it("waits, and goes out by itself when they answer", async () => {
        await waiting()
        expect(engine.send).not.toHaveBeenCalled()
        expect(host.querySelector('[data-testid="not-sent"]')).toBeNull()
        engine.checksLoading = false
        await render()
        expect(engine.send).toHaveBeenCalledTimes(1)
        expect(engine.send).toHaveBeenCalledWith(expect.objectContaining({text: "from Home"}))
    })

    it("is the person's to send again once a message of theirs went first", async () => {
        await waiting()
        engine.sendInFlight = true
        await render()
        engine.sendInFlight = false
        engine.checksLoading = false
        await render()
        expect(engine.send).not.toHaveBeenCalled()
        expect(host.querySelector('[data-testid="not-sent"]')?.textContent).toContain("from Home")
        await press("task-retry")
        expect(engine.send).toHaveBeenCalledWith(expect.objectContaining({text: "from Home"}))
    })
})
