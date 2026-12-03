// @vitest-environment jsdom
/**
 * The slots the builder chat fills in the live conversation: the empty state, the
 * chip inside the composer, the part under the composer, the composer placeholder and input
 * handle, no `/` palette, and what shows with a sent user message. With none of them set, the
 * session's own conversation renders as before.
 */
import {act, type ReactNode} from "react"

import {createStore, Provider} from "jotai"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

const calls = vi.hoisted(() => ({
    respond: vi.fn(),
    approveAll: vi.fn(),
    sendToolOutput: vi.fn(),
    removeQueued: vi.fn(),
    sendQueuedNow: vi.fn(),
    steerRespond: vi.fn(),
    sendPendingTask: vi.fn(),
    rewind: vi.fn(),
}))
const dialog = vi.hoisted(() => ({confirm: vi.fn()}))
const modelSetup = vi.hoisted(() => ({blocked: false, loading: false, canFix: false}))
const engine = vi.hoisted(() => ({isEmpty: false, isHydrating: false}))

const approval = {approvalId: "gate-1", toolName: "send_email"}

vi.mock("@agenta/chat/hooks", () => ({
    useAgentConversation: () => ({
        messages: [
            {
                id: "m1",
                role: "user",
                parts: [{type: "text", text: "line\n\nHello"}],
                metadata: {display_content: "Hello"},
            },
        ],
        turns: [{id: "t1", hidden: false, isUser: false, message: {}}],
        isHydrating: engine.isHydrating,
        isEmpty: engine.isEmpty,
        queued: [{id: "q1", text: "queued text"}],
        editingId: null,
        hitlPending: true,
        stopped: false,
        status: "ready",
        sendInFlight: false,
        approvals: {
            open: true,
            recoverable: false,
            answered: false,
            responding: false,
            errorText: null,
            settledIds: new Set(),
            respond: calls.respond,
            approveAll: calls.approveAll,
        },
        sendToolOutput: calls.sendToolOutput,
        removeQueued: calls.removeQueued,
        sendQueuedNow: calls.sendQueuedNow,
        sendNowPending: false,
        adoptRevision: vi.fn(),
        beginEdit: vi.fn(),
        cancelEdit: vi.fn(() => ""),
        revalidate: vi.fn(),
        send: vi.fn(),
        stop: vi.fn(),
        voidPendingResume: vi.fn(),
        interactionChanged: vi.fn(),
        rewind: calls.rewind,
        steer: vi.fn(),
        keepRefusedSend: vi.fn(),
        commitEdit: vi.fn(),
        inputBusy: false,
        retryHistory: vi.fn(),
    }),
    useAgentModelKeyStatus: () => ({gateActive: false, loading: false}),
    useAgentModelSetup: () => modelSetup,
    // The docks open only when the screen enables them, as the real hooks do.
    useElicitationDock: ({enabled}: {enabled: boolean}) => ({
        open: enabled,
        settlingIds: new Set(),
        settle: calls.sendToolOutput,
        dismiss: vi.fn(),
    }),
    useConnectionDock: ({enabled}: {enabled: boolean}) => ({
        open: enabled,
        stack: enabled ? [{toolCallId: "connect-1"}] : [],
        bringForward: vi.fn(),
        shortcutsEnabled: true,
        settlingIds: new Set(),
        settle: calls.sendToolOutput,
        dismiss: vi.fn(),
    }),
    useSecretDock: ({enabled}: {enabled: boolean}) => ({
        open: enabled,
        front: enabled ? {toolCallId: "secret-1"} : null,
        settlingIds: new Set(),
        settle: calls.sendToolOutput,
        dismiss: vi.fn(),
    }),
    useComposerAttachments: () => ({restoreAttachments: vi.fn(), setRejections: vi.fn()}),
}))

vi.mock("@agenta/chat/components", () => ({
    ModelSetupBanner: () => null,
    ConnectionFocusProvider: ({children}: {children: ReactNode}) => children,
    ConnectionWarningStrip: () => null,
    ConnectionDock: () => <div data-testid="connection-dock" />,
    ConnectionPeek: () => null,
    ElicitationDock: () => <div data-testid="elicitation-dock" />,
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
    // A card that answers whatever it is told to: the guard must not depend on it hiding buttons.
    ApprovalCard: ({
        readOnly,
        onRespond,
        onApproveAll,
    }: {
        readOnly?: boolean
        onRespond: (input: {approvalId: string; approved: boolean}) => void
        onApproveAll: () => void
    }) => (
        <div data-testid="approval-card" data-read-only={readOnly ? "true" : "false"}>
            <button
                data-testid="approve"
                onClick={() => onRespond({approvalId: "gate-1", approved: true})}
            />
            <button data-testid="approve-all" onClick={() => onApproveAll()} />
        </div>
    ),
}))

vi.mock("@agenta/chat/model", () => ({
    getInteractionAvailability: () => ({approvals: true, parkedDocks: true}),
    getLivePendingApprovals: () => [approval],
    isSessionTurnStopping: () => false,
    deriveRemoteTurnPresentation: () => ({showActivity: false}),
}))
vi.mock("@agenta/chat/skin", () => ({resolveToolDisplay: (name: string) => ({label: name})}))
vi.mock("@agenta/chat/assets", () => ({
    latestTurnId: () => null,
    resolveStopExecution: vi.fn(),
    shouldShowStopControl: () => false,
    restoreRefusedSend: vi.fn(),
    scrollEdgeMask: () => "none",
}))
vi.mock("@agenta/chat/state", () => ({getSessionTurnId: () => null, runKey: () => ""}))
vi.mock("@agenta/entities/session", async () => {
    const {atom} = await import("jotai")
    return {
        cancelSessionExecution: vi.fn(),
        dropUnacceptedLocalSessionAtom: atom(null, () => undefined),
        markLocalSessionAcceptedAtom: atom(null, () => undefined),
        registerLocalSessionAtom: atom(null, () => undefined),
        isSessionFresh: () => false,
    }
})
vi.mock("@agenta/entities/workflow", async () => {
    const {atom} = await import("jotai")
    const ready = atom(true)
    const name = atom("Support triage")
    return {
        invalidateAgentCommittedRevisionCache: vi.fn(),
        workflowBuildKitOverlayReadyAtomFamily: () => ready,
        workflowMolecule: {selectors: {artifactName: () => name}},
    }
})
vi.mock("@agenta/entity-ui/agent", () => ({
    AgentIntroCard: () => <div data-testid="intro-card" />,
}))
vi.mock("@agenta/entity-ui/needs-setup", () => ({
    modelSetupPlaceholder: () => "Set up the model to send messages",
}))
vi.mock("@agenta/entity-ui/clientTools", () => ({
    SecretRequestDock: () => <div data-testid="secret-dock" />,
}))
vi.mock("@agenta/entity-ui/onboarding", () => ({
    PersonalAccountsCard: () => null,
}))
vi.mock("@/features/chat/usePersonalSetupStep", () => ({
    usePersonalSetupStep: () => ({open: false, items: [], pendingKeys: new Set()}),
}))
vi.mock("@agenta/shared/utils", () => ({isOnScreen: () => true, isOverlayOpen: () => false}))
// The builder's approval choices load the entities package, which needs the real utils.
vi.mock("@/features/chat/useBuilderApprovalChoices", () => ({
    useBuilderApprovalChoices: () => ({alwaysApprove: undefined, autoApprove: undefined}),
}))
vi.mock("@agenta/ui/app-message", () => ({
    message: {warning: vi.fn()},
    modal: dialog,
}))
vi.mock("@agenta/ui/components/presentational", () => ({ChatBubble: () => null}))
vi.mock("@agenta/editor/quote-selection", () => ({QuoteSelectionLayer: () => null}))
vi.mock("@agenta/ui/shortcuts", () => ({
    isAltChord: (e: KeyboardEvent) => e.altKey && !e.ctrlKey && !e.metaKey,
}))
vi.mock("@agenta/ui/ui", () => ({Button: () => null}))
vi.mock("@tanstack/react-query", () => ({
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
        scrollClassName,
    }: {
        children: ReactNode
        footer?: ReactNode
        scrollRef?: React.Ref<HTMLDivElement>
        scrollClassName?: string
    }) => (
        <div ref={scrollRef} data-testid="scroller" data-scroll-class={scrollClassName ?? ""}>
            {children}
            {footer}
        </div>
    ),
}))
vi.mock("@/features/context/useProjectPermission", () => ({useProjectPermission: () => true}))
vi.mock("@/features/home/pendingTask", async () => {
    const {atom} = await import("jotai")
    return {
        pendingTasksAtom: atom({
            "session-1": {text: "held task", delivery: "failed", parts: []},
        }),
        sendPendingTaskAtom: atom(null, (_get, _set, input: unknown) =>
            calls.sendPendingTask(input),
        ),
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
vi.mock("@/features/chat/buildKitWait", () => ({waitForBuildKit: async () => true}))
vi.mock("@/features/chat/hasUnsavedConfigEdits", () => ({hasUnsavedConfigEdits: () => false}))
vi.mock("@/features/chat/steer", () => ({isSteerEnabled: () => true}))
vi.mock("@/features/chat/turnStatus", () => ({
    deriveMobileRemoteTurnPresentation: () => ({showActivity: false}),
    showTrailingWorkingPulse: () => false,
}))
vi.mock("@/features/chat/turnRowClass", () => ({mobileTurnRowClass: ""}))
vi.mock("@/features/chat/states/ChatStates", () => ({ChatLoading: () => null}))
vi.mock("@/features/chat/states/PendingTaskError", () => ({
    PendingTaskError: ({onRetry, retryDisabled}: {onRetry: () => void; retryDisabled: boolean}) => (
        <button
            data-testid="task-retry"
            data-disabled={retryDisabled ? "true" : "false"}
            onClick={onRetry}
        />
    ),
}))
vi.mock("@/features/chat/ConnectModelStrip", () => ({ConnectModelStrip: () => null}))
vi.mock("@/features/wallet/CreditAlertStrip", () => ({CreditAlertStrip: () => null}))
vi.mock("@/features/chat/useOpenModelSetup", () => ({useOpenModelSetup: () => vi.fn()}))
vi.mock("@/features/chat/Composer", () => ({
    Composer: ({
        placeholder,
        headerExtra,
        hideSlashCommands,
        inputRef,
        modelButtonHidden,
    }: {
        placeholder?: string
        headerExtra?: ReactNode
        hideSlashCommands?: boolean
        inputRef?: {current: unknown}
        modelButtonHidden?: boolean
    }) => {
        composerSeen.inputRef = inputRef
        return (
            <div
                data-testid="composer"
                data-placeholder={placeholder ?? ""}
                data-hide-slash-commands={hideSlashCommands ? "true" : "false"}
                data-model-button-hidden={String(modelButtonHidden)}
            >
                {headerExtra}
            </div>
        )
    },
}))
const composerSeen = vi.hoisted(() => ({inputRef: undefined as undefined | {current: unknown}}))
vi.mock("@/features/chat/TranscriptTurns", () => ({
    TranscriptTurns: ({
        readUserMessageAccessory: read,
    }: {
        readUserMessageAccessory: ((id: string, firstShownId?: string) => ReactNode) | null
    }) => <div data-testid="accessory">{read ? read("m1") : "none"}</div>,
}))
vi.mock("@/features/chat/useApprovalActions", () => ({
    useApprovalActions: () => ({phase: "idle", errorText: null, respond: calls.steerRespond}),
}))
vi.mock("@/features/chat/useSessionWatch", () => ({useSessionWatch: () => ({connected: true})}))
// No child session waits here; the child cards have their own test.
vi.mock("@/features/chat/useChildApprovals", () => ({useChildApprovals: () => []}))
vi.mock("@/features/chat/ChildSessionApproval", () => ({ChildSessionApproval: () => null}))
// The builder follow reads `@agenta/playground/state`; it has its own test.
vi.mock("@/features/builder/useBuilderCommitChecks", () => ({
    useBuilderCommitChecks: () => undefined,
}))
vi.mock("@/features/chat/useStartBlankSession", () => ({useStartBlankSession: () => vi.fn()}))
vi.mock("@/features/chat/useTranscriptAutoScroll", () => ({
    useTranscriptAutoScroll: () => ({ref: {current: null}, onScroll: vi.fn(), edgeMask: ""}),
}))

import {LiveConversation} from "@/features/chat/LiveConversation"
;(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT: boolean}).IS_REACT_ACT_ENVIRONMENT =
    true

let host: HTMLDivElement
let root: Root

beforeEach(() => {
    engine.isEmpty = true
    engine.isHydrating = false
    composerSeen.inputRef = undefined
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
})

afterEach(() => {
    act(() => root.unmount())
    host.remove()
})

const base = {
    entityId: "rev-1",
    sessionId: "session-1",
    projectId: "p1",
    workspaceId: "w1",
    running: false,
    stopStateLoading: false,
    sharedReader: false,
    embedded: true,
}

const render = async (props: Partial<Parameters<typeof LiveConversation>[0]> = {}) => {
    await act(async () => {
        root.render(
            <Provider store={createStore()}>
                <LiveConversation {...base} {...props} />
            </Provider>,
        )
    })
}

const byId = (id: string) => host.querySelector(`[data-testid="${id}"]`)

describe("LiveConversation slots", () => {
    it("renders the session conversation as before when no slot is set", async () => {
        await render()
        expect(byId("intro-card")).not.toBeNull()
        const composer = byId("composer")!
        expect(composer.getAttribute("data-placeholder")).toBe("")
        expect(composer.getAttribute("data-hide-slash-commands")).toBe("false")
        expect(composer.getAttribute("data-model-button-hidden")).toBe("false")
        expect(composer.textContent).toBe("")
        expect(byId("accessory")!.textContent).toBe("none")
        expect(byId("below")).toBeNull()
    })

    it("puts each slot in its place", async () => {
        const inputRef = {current: null}
        await render({
            emptyState: <div data-testid="empty" />,
            composerHeaderExtra: <span data-testid="chip" />,
            belowComposer: <div data-testid="below" />,
            composerPlaceholder: "Ask the builder about this agent",
            inputRef,
            hideSlashCommands: true,
            userMessageAccessory: (message) => (
                <span data-testid="sent-chip">{String(message.metadata && "seen")}</span>
            ),
        })
        expect(byId("empty")).not.toBeNull()
        expect(byId("intro-card")).toBeNull()
        const composer = byId("composer")!
        expect(composer.querySelector('[data-testid="chip"]')).not.toBeNull()
        expect(composer.getAttribute("data-placeholder")).toBe("Ask the builder about this agent")
        expect(composer.getAttribute("data-hide-slash-commands")).toBe("true")
        // The builder chats keep the model button with no palette.
        expect(composer.getAttribute("data-model-button-hidden")).toBe("false")
        expect(composerSeen.inputRef).toBe(inputRef)
        expect(byId("below")).not.toBeNull()
        // The accessory gets the stored message, full text and metadata included.
        expect(byId("sent-chip")?.textContent).toBe("seen")
    })

    it("shows the new chat slots around the composer only while the chat is new and loaded", async () => {
        const slots = {
            aboveComposer: <div data-testid="above" />,
            belowComposer: <div data-testid="below" />,
            newChatFooter: <div data-testid="footer" />,
        }
        await render(slots)
        const order = [...host.querySelectorAll("[data-testid]")]
            .map((node) => node.getAttribute("data-testid"))
            .filter((id) => ["above", "composer", "below", "footer"].includes(id ?? ""))
        expect(order).toEqual(["above", "composer", "below", "footer"])

        // A chat that still loads its messages is not new: no quick actions, no recent chats.
        engine.isHydrating = true
        await render(slots)
        expect(byId("above")).toBeNull()
        expect(byId("footer")).toBeNull()

        engine.isHydrating = false
        engine.isEmpty = false
        await render(slots)
        expect(byId("above")).toBeNull()
        expect(byId("footer")).toBeNull()
        expect(byId("below")).not.toBeNull()
    })

    it("groups a new chat in the middle or at the top, and keeps the composer mounted after the first message", async () => {
        await render({newChatLayout: "middle", emptyState: <div data-testid="empty" />})
        expect(byId("scroller")!.getAttribute("data-scroll-class")).toBe("basis-auto")
        const composer = byId("composer")
        expect(composer!.parentElement!.className).toContain("grow")

        await render({newChatLayout: "top", emptyState: <div data-testid="empty" />})
        expect(byId("scroller")!.getAttribute("data-scroll-class")).toBe("grow-0 basis-auto")

        // The first message: the default layout, and the same composer node (no remount).
        engine.isEmpty = false
        await render({newChatLayout: "top", emptyState: <div data-testid="empty" />})
        expect(byId("scroller")!.getAttribute("data-scroll-class")).toBe("")
        expect(byId("composer")).toBe(composer)
        expect(composer!.parentElement!.className).toBe("relative")
    })

    it("keeps the session layout when no new chat layout is set", async () => {
        await render({emptyState: <div data-testid="empty" />})
        expect(byId("scroller")!.getAttribute("data-scroll-class")).toBe("")
        expect(byId("composer")!.parentElement!.className).toBe("relative")
    })

    it("hides the model button while the model needs setup", async () => {
        modelSetup.blocked = true
        try {
            await render({hideSlashCommands: true})
            expect(byId("composer")!.getAttribute("data-model-button-hidden")).toBe("true")
        } finally {
            modelSetup.blocked = false
        }
    })
})
