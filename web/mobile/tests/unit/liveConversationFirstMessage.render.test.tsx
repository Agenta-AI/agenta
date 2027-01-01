// @vitest-environment jsdom
/**
 * The first message of a chat carries the build kit of a person who may edit workflows. The answer
 * to that check can still be loading, can fail once or can have changed when the message is sent.
 *
 * The screen, the wait and the permission and build-kit atoms are real. The chat engine is a stub
 * that notes, at each send, whether the build kit is there; the API's answer is a stub too.
 */
import {act, type ReactNode} from "react"

import {projectPermissionQueryKey} from "@agenta/entities/access"
import {
    workflowAgentTemplateOverlayAtomFamily,
    workflowLocalServerDataAtomFamily,
    type Workflow,
} from "@agenta/entities/workflow"
import {projectIdAtom, sessionAtom} from "@agenta/shared/state"
import {QueryClient, QueryClientProvider} from "@tanstack/react-query"
import {createStore, Provider} from "jotai"
import {queryClientAtom} from "jotai-tanstack-query"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

const stubs = vi.hoisted(() => ({
    checkPermissions: vi.fn(),
    engineSend: vi.fn(),
    compose: null as null | ((input: {text: string; parts: []; stagedFiles: []}) => Promise<void>),
}))

vi.mock("@agenta/sdk/resources", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@agenta/sdk/resources")>()),
    getAccessClient: () => ({checkPermissions: stubs.checkPermissions}),
}))

vi.mock("@agenta/chat/dock", async () =>
    (await import("./helpers/dockModuleMock")).dockModuleMock(),
)
vi.mock("@agenta/chat/hooks", () => {
    const closedDock = {
        open: false,
        queue: [],
        requests: [],
        settlingIds: new Set(),
        settle: vi.fn(),
        dismiss: vi.fn(),
    }
    return {
        useAgentConversation: () => ({
            messages: [],
            turns: [],
            isHydrating: false,
            isEmpty: true,
            queued: [],
            editingId: null,
            status: "ready",
            sendInFlight: false,
            approvals: {approvals: [], settledIds: new Set(), dismissedIds: new Set()},
            failedSends: [],
            send: stubs.engineSend,
            revalidate: vi.fn(),
            stop: vi.fn(),
            voidPendingResume: vi.fn(),
            adoptRevision: vi.fn(),
            interactionChanged: vi.fn(),
        }),
        useAgentModelKeyStatus: () => ({gateActive: false, loading: false}),
        useAgentSkillNames: () => new Set<string>(),
        useAgentModelSetup: () => ({blocked: false, loading: false, canFix: false}),
        useElicitationDock: () => closedDock,
        useConnectionDock: () => closedDock,
        useSecretDock: () => closedDock,
        useComposerAttachments: () => ({
            files: [],
            restoreAttachments: vi.fn(),
            setRejections: vi.fn(),
        }),
    }
})
vi.mock("@agenta/chat/components", () => ({
    QuoteReplyBox: () => null,
    ModelSetupBanner: () => null,
    ConnectionFocusProvider: ({children}: {children: ReactNode}) => children,
    ConnectionWarningStrip: () => null,
    ConnectionDock: () => null,
    ConnectionPeek: () => null,
    ElicitationDock: () => null,
    QueuedMessagesDock: () => null,
    ApprovalCard: () => null,
}))
vi.mock("@agenta/editor/quote-selection", () => ({
    QuoteSelectionLayer: () => null,
    useStagedQuotes: () => [],
}))
vi.mock("@agenta/entity-ui/agent", () => ({AgentIntroCard: () => null}))
vi.mock("@agenta/entity-ui/onboarding", () => ({PersonalAccountsCard: () => null}))
vi.mock("@/components/ScreenScaffold", () => ({
    ScreenScaffold: ({children, footer}: {children: ReactNode; footer?: ReactNode}) => (
        <div>
            {children}
            {footer}
        </div>
    ),
}))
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
vi.mock("@/features/wallet/CreditAlertStrip", () => ({CreditAlertStrip: () => null}))
vi.mock("@/features/chat/usePersonalSetupStep", () => ({
    usePersonalSetupStep: () => ({open: false, items: [], pendingKeys: new Set()}),
}))
vi.mock("@/features/chat/ConnectModelStrip", () => ({ConnectModelStrip: () => null}))
vi.mock("@/features/chat/useOpenModelSetup", () => ({useOpenModelSetup: () => vi.fn()}))
vi.mock("@/features/chat/TranscriptTurns", () => ({TranscriptTurns: () => null}))
vi.mock("@/features/chat/Composer", () => ({
    Composer: ({onSend}: {onSend: NonNullable<typeof stubs.compose>}) => {
        stubs.compose = onSend
        return null
    },
}))
vi.mock("@/features/chat/useApprovalActions", () => ({
    useApprovalActions: () => ({phase: "idle", errorText: null, respond: vi.fn()}),
}))
vi.mock("@/features/chat/useSessionWatch", () => ({useSessionWatch: () => ({connected: true})}))
vi.mock("@/features/chat/useChildApprovals", () => ({useChildApprovals: () => []}))
vi.mock("@/features/chat/ChildSessionApproval", () => ({ChildSessionApproval: () => null}))
vi.mock("@/features/builder/useBuilderCommitChecks", () => ({
    useBuilderCommitChecks: () => undefined,
}))
vi.mock("@/features/chat/useStartBlankSession", () => ({useStartBlankSession: () => vi.fn()}))
vi.mock("@/features/chat/ChatOriginLine", () => ({ChatOriginLine: () => null}))
vi.mock("@/features/chat/ChildSessionLink", () => ({ChildSessionLink: () => null}))

import {LiveConversation} from "@/features/chat/LiveConversation"
import {useProjectPermission} from "@/features/context/useProjectPermission"
;(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT: boolean}).IS_REACT_ACT_ENVIRONMENT =
    true

const PROJECT = "proj-1"
const AGENT = "local-agent-1"
const STALE_MS = 60_000

let host: HTMLDivElement
let root: Root
let client: QueryClient
let sentWithKit: boolean[]

beforeEach(() => {
    stubs.checkPermissions.mockReset()
    stubs.engineSend.mockReset()
    stubs.compose = null
    sentWithKit = []
    client = new QueryClient()
    client.setQueryData(["agentBuildKitOverlay", "__ag__build_kit", PROJECT], {
        tools: [{op: "read_file", type: "platform"}],
    })
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
})

afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    client.clear()
})

/** A panel beside the chat that asks for the same permission first, as the agent menu does. */
function PanelBesideTheChat() {
    useProjectPermission(PROJECT, "edit_workflows")
    return null
}

/** The API's answers for `edit_workflows`, in order; the last one repeats. */
function answerEditCheck(...answers: (() => Promise<object>)[]) {
    let asked = 0
    stubs.checkPermissions.mockImplementation(({action}: {action: string}) =>
        action === "edit_workflows"
            ? answers[Math.min(asked++, answers.length - 1)]()
            : Promise.resolve({}),
    )
}

/** Open a new chat, as a person whose last known answer is `cached`, and send a message. */
async function sendFirstMessage({
    cached,
    panelFirst = false,
}: {cached?: {allowed: boolean}; panelFirst?: boolean} = {}) {
    const store = createStore()
    store.set(queryClientAtom, client)
    store.set(projectIdAtom, PROJECT)
    store.set(sessionAtom, true)
    store.set(workflowLocalServerDataAtomFamily(AGENT), {
        id: AGENT,
        flags: {is_agent: true},
        data: {uri: "agenta:builtin:agent:v0"},
    } as Workflow)
    if (cached) {
        client.setQueryData(projectPermissionQueryKey(PROJECT, "edit_workflows"), cached.allowed, {
            updatedAt: Date.now() - STALE_MS,
        })
    }
    stubs.engineSend.mockImplementation(async () => {
        sentWithKit.push(store.get(workflowAgentTemplateOverlayAtomFamily(AGENT)) !== null)
    })
    await act(async () =>
        root.render(
            <QueryClientProvider client={client}>
                <Provider store={store}>
                    {panelFirst ? <PanelBesideTheChat /> : null}
                    <LiveConversation
                        parentOwnsShell
                        entityId={AGENT}
                        sessionId="session-1"
                        projectId={PROJECT}
                        workspaceId="ws-1"
                        running={false}
                        stopStateLoading={false}
                        sharedReader={false}
                        agentId="agent-1"
                    />
                </Provider>
            </QueryClientProvider>,
        ),
    )
    let sending: Promise<void> = Promise.resolve()
    await act(async () => {
        sending = stubs.compose!({text: "hello", parts: [], stagedFiles: []})
    })
    return {sent: () => act(async () => sending)}
}

const allow = async () => ({})
const fail = () => Promise.reject(new Error("network"))
const refuse = () => Promise.reject({statusCode: 403})

describe("the first message while the edit permission is being checked", () => {
    it.each([
        ["loads", undefined],
        ["changes from a refusal to an allowance", {allowed: false}],
    ])("waits while the answer %s, then is sent once with the build kit", async (_, cached) => {
        let answer: () => void = () => {}
        const pending = new Promise<object>((resolve) => (answer = () => resolve({})))
        answerEditCheck(() => pending)
        const {sent} = await sendFirstMessage({cached})
        expect(sentWithKit).toEqual([])

        answer()
        await sent()
        expect(sentWithKit).toEqual([true])
    })

    it.each([
        ["the chat", false],
        ["a panel beside it", true],
    ])("is sent with the build kit when the check of %s fails once", async (_, panelFirst) => {
        answerEditCheck(fail, allow)
        const {sent} = await sendFirstMessage({panelFirst})
        await sent()
        expect(sentWithKit).toEqual([true])
    })

    it("is sent without the build kit when the check keeps failing", async () => {
        answerEditCheck(fail)
        const {sent} = await sendFirstMessage()
        await sent()
        expect(sentWithKit).toEqual([false])
    })

    it("is sent without the build kit to a person who may not edit", async () => {
        answerEditCheck(refuse)
        const {sent} = await sendFirstMessage()
        await sent()
        expect(sentWithKit).toEqual([false])
    })
})
