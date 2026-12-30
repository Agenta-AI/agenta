// @vitest-environment jsdom
/**
 * The builder page's chat: ideas take the place of the quick actions for a new agent, and a chat
 * opened from the address has neither of them, nor the placeholder of a new chat.
 */
import {act, type ReactNode} from "react"

import {QueryClientProvider} from "@tanstack/react-query"
import {createStore, Provider} from "jotai"
import {queryClientAtom} from "jotai-tanstack-query"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

interface ChatProps {
    aboveComposer?: ReactNode
    composerPlaceholder?: string
}
vi.mock("@/features/chat/LiveConversation", () => ({
    LiveConversation: (props: ChatProps) => {
        return (
            <div>
                <div data-testid="above">{props.aboveComposer}</div>
                <div data-testid="composer" data-placeholder={props.composerPlaceholder} />
            </div>
        )
    },
}))
vi.mock("@/features/sessions/useLivenessPoll", () => ({
    useLivenessPoll: () => ({data: [], isLoading: false}),
}))
vi.mock("@/features/builder-page/AgentPicker", () => ({
    AgentPicker: ({trigger}: {trigger: ReactNode}) => trigger,
}))
vi.mock("@/features/builder-page/NewBuilderChat", () => ({NewBuilderChat: () => null}))
vi.mock("@/features/builder-page/MoreIdeasDialog", () => ({MoreIdeasDialog: () => null}))
vi.mock("next/router", () => import("../support/nextRouter").then((m) => m.nextRouterModule))

import {BuilderPageChat} from "@/features/builder-page/BuilderPageChat"
import {queryClient} from "@/lib/queryClient"
;(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT: boolean}).IS_REACT_ACT_ENVIRONMENT =
    true

let host: HTMLDivElement
/** A store that reads the app's query client, as the app's host hydrates it. */
const store = () => {
    const value = createStore()
    value.set(queryClientAtom, queryClient)
    return value
}
let root: Root

beforeEach(() => {
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
})

afterEach(() => {
    act(() => root.unmount())
    queryClient.clear()
    host.remove()
})

const render = async (isNew: boolean, newAgent = false) => {
    await act(async () => {
        root.render(
            <QueryClientProvider client={queryClient}>
                <Provider store={store()}>
                    <BuilderPageChat
                        builderRevisionId="builder-rev"
                        sessionId="chat-1"
                        isNew={isNew}
                        userId="user-1"
                        workspaceId="w1"
                        projectId="p1"
                        paneAgent={null}
                        activeTabKey={null}
                        onFirstSend={() => undefined}
                        onMessagesChanged={() => undefined}
                        dialogContainer={null}
                        newAgent={newAgent}
                    />
                </Provider>
            </QueryClientProvider>,
        )
    })
}

const byId = (id: string) => host.querySelector(`[data-testid="${id}"]`)

describe("BuilderPageChat", () => {
    it("shows ideas for a new agent in place of the quick actions", async () => {
        await render(true, true)
        const above = byId("above")
        expect(above?.querySelector('[data-testid="builder-page-new-agent-ideas"]')).not.toBe(null)
        expect(above?.querySelector('[data-testid="builder-page-quick-actions"]')).toBe(null)
    })

    it("does not ask what to build in a chat opened from the address", async () => {
        await render(false)
        expect(byId("composer")?.getAttribute("data-placeholder")).not.toBe(
            "Describe the job, or pick an agent",
        )
        expect(byId("above")?.childElementCount).toBe(0)
    })
})
