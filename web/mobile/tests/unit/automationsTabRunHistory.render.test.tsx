// @vitest-environment jsdom
/**
 * Where an automation opens. "Run history" in a row's menu opens the automation with its history
 * on top, so Back returns to the automation. A builder tab always shows its automation, and a link
 * to another tab wins over it.
 */
import {useState} from "react"

import {act, render} from "@testing-library/react"
import {createStore, Provider} from "jotai"
import {beforeEach, describe, expect, it, vi} from "vitest"

const stack = vi.hoisted(() => ({depth: 0, open: vi.fn()}))
const read = vi.hoisted(() => ({automations: [] as unknown[], isLoading: false}))
const list = vi.hoisted(() => ({props: null as null | {onOpenRuns: (row: {id: string}) => void}}))
const router = vi.hoisted(() => ({replace: vi.fn()}))
vi.mock("next/router", () => ({useRouter: () => router}))
vi.mock("@agenta/automation-ui", () => ({
    AutomationList: (props: typeof list.props) => {
        list.props = props
        return null
    },
    useAgentAutomations: () => ({load: {}, references: {}}),
    useAutomations: () => ({...read}),
}))
vi.mock("@agenta/ui/pane", () => ({PaneBody: ({children}: {children: unknown}) => children}))
vi.mock("@agenta/ui/view-stack", () => ({useViewStack: () => ({...stack})}))
vi.mock("@/features/context/useProjectPermission", () => ({
    useProjectPermissionState: () => ({pending: false, allowed: true}),
}))
vi.mock("@/features/automations/automationView", () => ({
    automationView: "automation",
    automationNewView: "new",
}))

import {AutomationsTab} from "@/features/agent-layout/AutomationsTab"
import {AutomationTabRoot} from "@/features/builder-page/AutomationTabRoot"
import {
    builderTabKey,
    builderTabsAtomFamily,
    builderTabsStorageKey,
    parseTabParam,
} from "@/features/builder-page/builderTabs"
import {useBuilderTabs} from "@/features/builder-page/useBuilderTabs"

beforeEach(() => {
    window.localStorage.clear()
    builderTabsAtomFamily.remove("chat-1")
    stack.depth = 0
    stack.open.mockClear()
    router.replace.mockReset()
    Object.assign(read, {automations: [], isLoading: false})
})

describe("the Automations tab", () => {
    it("opens Run history over the automation", () => {
        render(<AutomationsTab revisionId="rev-1" workspaceId="w1" projectId="p1" />)
        list.props?.onOpenRuns({id: "auto-1"})
        expect(stack.open).toHaveBeenCalledWith(
            "automation",
            expect.objectContaining({automationId: "auto-1", openRuns: true}),
            {kind: "project"},
        )
    })
})

describe("a builder tab of an automation", () => {
    it("opens it at once, and again when the view is left", () => {
        const tab = (onState = vi.fn()) => (
            <AutomationTabRoot
                automationId="auto-1"
                workspaceId="w1"
                projectId="p1"
                onState={onState}
            />
        )
        const {rerender} = render(tab())
        expect(stack.open).toHaveBeenCalledTimes(1)
        stack.depth = 1
        rerender(tab())
        expect(stack.open).toHaveBeenCalledTimes(1)
        stack.depth = 0
        rerender(tab())
        expect(stack.open).toHaveBeenCalledTimes(2)
    })

    it("says that it loads, then the automation's name", () => {
        const onState = vi.fn()
        const tab = () => (
            <AutomationTabRoot
                automationId="auto-1"
                workspaceId="w1"
                projectId="p1"
                onState={onState}
            />
        )
        read.isLoading = true
        const {rerender} = render(tab())
        expect(onState).toHaveBeenLastCalledWith({name: "", loading: true})
        Object.assign(read, {isLoading: false, automations: [{id: "auto-1", name: "Digest"}]})
        rerender(tab())
        expect(onState).toHaveBeenLastCalledWith({name: "Digest", loading: false})
    })
})

/** The page's part in a tab change: the address, the tabs and the content of the active tab. */
const Page = ({link}: {link: string}) => {
    const [tab, setTab] = useState<string | null>(link)
    router.replace.mockImplementation(async (url: string) => {
        // Two tabs that send the address back and forth must fail the test, not hang it.
        if (router.replace.mock.calls.length < 10)
            setTab(new URL(url, "http://app.test").searchParams.get("tab"))
        return true
    })
    const {state, rename} = useBuilderTabs({
        sessionId: "chat-1",
        routeChatId: "chat-1",
        tab: tab ?? undefined,
        linkedAgentId: null,
        workspaceId: "w1",
        projectId: "p1",
    })
    const active = state.tabs.find((held) => builderTabKey(held) === state.active)
    return (
        <>
            <output data-address={tab}>{state.active}</output>
            {active?.kind === "automation" ? (
                <AutomationTabRoot
                    key={active.id}
                    automationId={active.id}
                    workspaceId="w1"
                    projectId="p1"
                    onState={({name}) => void rename(builderTabKey(active), name)}
                />
            ) : null}
        </>
    )
}

describe("a link to a builder tab", () => {
    it.each([
        ["automation:auto-1", "agent:b"],
        ["automation:auto-1", "automation:auto-2"],
        ["agent:a", "agent:b"],
        ["agent:a", "automation:auto-2"],
    ])("with %s stored as active, opens %s", async (stored, link) => {
        read.automations = [
            {id: "auto-1", name: "Digest"},
            {id: "auto-2", name: "Report"},
        ]
        window.localStorage.setItem(
            builderTabsStorageKey("chat-1"),
            JSON.stringify({tabs: [parseTabParam(stored)], active: stored}),
        )
        const {container} = await act(async () =>
            render(
                <Provider store={createStore()}>
                    <Page link={link} />
                </Provider>,
            ),
        )
        const shown = container.querySelector("output")
        expect(shown?.textContent).toBe(link)
        expect(shown?.dataset.address).toBe(link)
        expect(router.replace).not.toHaveBeenCalled()
        const {active, tabs} = JSON.parse(
            window.localStorage.getItem(builderTabsStorageKey("chat-1")) ?? "null",
        )
        expect(active).toBe(link)
        expect(tabs).toHaveLength(2)
    })
})
