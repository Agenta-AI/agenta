// @vitest-environment jsdom
/**
 * Escape in the agent pane outside the view stack: the phone section screen.
 */
import {useContext} from "react"

import {PhoneSectionsContext} from "@agenta/entity-ui/drill-in"
import {PaneLayoutProvider} from "@agenta/ui/pane"
import {QueryClientProvider} from "@tanstack/react-query"
import {act, cleanup, fireEvent, render, screen} from "@testing-library/react"
import {createStore, Provider} from "jotai"
import {queryClientAtom} from "jotai-tanstack-query"
import {afterEach, describe, expect, it, vi} from "vitest"

import {AgentConfigHost} from "@/features/agent-layout/AgentConfigHost"
import {queryClient} from "@/lib/queryClient"

vi.mock("next/router", async (original) => ({
    ...(await original<object>()),
    useRouter: () => ({query: {}, basePath: "", asPath: "/"}),
}))
vi.mock("@/features/agent-layout/StackGuards", () => ({StackGuards: () => null}))
vi.mock("@/features/context/useProjectPermission", async (original) => ({
    ...(await original<object>()),
    useProjectPermissionState: () => ({pending: false, allowed: true}),
}))

afterEach(cleanup)

describe("AgentConfigHost phone section screen", () => {
    const OpenSkills = () => {
        const sections = useContext(PhoneSectionsContext)
        return (
            <button onClick={() => sections?.show("skills", "Skills")}>
                {sections?.shownKey ? `section ${sections.shownKey}` : "section rows"}
            </button>
        )
    }
    const host = (shown: boolean) => (
        <QueryClientProvider client={queryClient}>
            <Provider store={store}>
                <PaneLayoutProvider layout={{kind: "phone"}}>
                    <AgentConfigHost
                        agentId="agent-1"
                        revisionId="rev-1"
                        projectId="project-1"
                        readChannels={false}
                        rootTitle="Configuration"
                        shown={shown}
                        onWorkflowRevisionCommitted={() => undefined}
                    >
                        {() => <OpenSkills />}
                    </AgentConfigHost>
                </PaneLayoutProvider>
            </Provider>
        </QueryClientProvider>
    )
    const store = createStore()
    store.set(queryClientAtom, queryClient)

    it("Escape on a section screen goes back to the rows", async () => {
        render(host(true))
        await act(async () => screen.getByText("section rows").click())
        const button = screen.getByText("section skills")
        fireEvent.keyDown(button, {key: "Escape"})
        await screen.findByText("section rows")
    })

    it("a hidden pane drops its section screen, so it opens again at the root", async () => {
        const {rerender} = render(host(true))
        await act(async () => screen.getByText("section rows").click())
        expect(screen.getByText("section skills")).toBeTruthy()
        rerender(host(false))
        rerender(host(true))
        await screen.findByText("section rows")
    })
})
