// @vitest-environment jsdom
/** An open view hides the page's title row, so "Ask" is in the view's header on a wide window. */
import {useEffect, type ReactNode} from "react"

import {triggerCatalogView} from "@agenta/automation-ui"
import {PanePage, RightPaneHost} from "@agenta/ui/pane"
import {defineView, useViewStack, useViewTitle, type ViewDef} from "@agenta/ui/view-stack"
import {cleanup, fireEvent, render, screen, waitFor, within} from "@testing-library/react"
import {createStore, Provider} from "jotai"
import {afterEach, beforeEach, expect, it, vi} from "vitest"

vi.mock("next/router", () => ({
    useRouter: () => ({
        query: {},
        basePath: "",
        push: vi.fn(),
        events: {on: () => undefined, off: () => undefined, emit: () => undefined},
    }),
}))
vi.mock("@agenta/automation-ui", async (importOriginal) => {
    const row = {id: "sch-1", name: "Weekday digest", kind: "schedule", agentId: "agent-1", raw: {}}
    return {
        ...(await importOriginal<object>()),
        AutomationDetailBody: () => null,
        AutomationDeleteDialog: () => null,
        useRunPersonNotice: () => false,
        useSavedAutomation: () => ({kind: "ready", value: row}),
        useAutomationEditor: () => ({
            load: {kind: "ready", value: {automation: row}},
            draft: {agentId: "agent-1"},
        }),
    }
})
vi.mock("@/features/automations/useAutomationRunNow", () => ({
    useAutomationRunNow: () => ({run: vi.fn(), starting: false}),
}))
vi.mock("@/features/builder/BuilderPanel", () => ({
    BuilderPanel: ({subject}: {subject: {kind: string; id?: string}}) => (
        <div data-testid="builder">{`${subject.kind} ${subject.id}`}</div>
    ),
}))
// The page's title row, which an open view hides.
vi.mock("@/features/page-layout/PageLayout", () => ({
    PageLayout: ({actions, children}: {actions: ReactNode; children: ReactNode}) => (
        <>
            <div data-testid="title-row">{actions}</div>
            {children}
        </>
    ),
}))
vi.mock("@/features/chat/DrillInBridgeProvider", () => ({
    DrillInBridgeProvider: ({children}: {children: ReactNode}) => <>{children}</>,
}))
vi.mock("@/features/context/useBindProjectContext", () => ({
    useBindProjectContext: () => undefined,
}))
vi.mock("@/features/context/useProjectPermission", () => ({
    useProjectPermissionState: () => ({pending: false, allowed: true}),
}))
vi.mock("@agenta/entities/gatewayTrigger", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    useTriggerCatalogIntegrations: () => ({integrations: [], isLoading: true}),
    useTriggerConnectionsQuery: () => ({connections: [], isLoading: true}),
}))
vi.mock("@/features/nav/NavDrawer", () => ({NavDrawer: () => null}))

import {AgentConfigHost} from "@/features/agent-layout/AgentConfigHost"
import {AgentPageBuilderHost} from "@/features/agent-layout/AgentPageBuilderHost"
import {AgentBuilderButton} from "@/features/agent-pages/AgentBuilderButton"
import {AutomationDetailScreen} from "@/features/automations/AutomationDetailScreen"
import {automationView} from "@/features/automations/automationView"

let wide = true
beforeEach(() => {
    localStorage.clear()
    vi.stubGlobal("matchMedia", (query: string) => ({
        matches: wide && query.includes("min-width"),
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
    }))
    vi.stubGlobal(
        "ResizeObserver",
        class {
            observe() {}
            unobserve() {}
            disconnect() {}
        },
    )
})
afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    wide = true
})

const address = {workspaceId: "w", projectId: "p"}
const skillView = defineView<Record<string, never>>({
    id: "test.skill",
    section: "skills",
    apply: "immediate",
    Component: () => {
        useViewTitle("Triage rules")
        return null
    },
})
function OpenView<P, R>({view, params}: {view: ViewDef<P, R>; params: P}) {
    const stack = useViewStack()
    useEffect(
        () => void stack.open(view, params, {kind: "project"}),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [],
    )
    return null
}
const config = (rootTitle: string, view: ReactNode) => (
    <PanePage phone={false}>
        <AgentConfigHost
            agentId="agent-1"
            revisionId="rev-1"
            projectId="p"
            readChannels={false}
            rootTitle={rootTitle}
            onWorkflowRevisionCommitted={() => undefined}
        >
            {() => view}
        </AgentConfigHost>
    </PanePage>
)
const agentPage = (rootTitle: string, view: ReactNode) => (
    <AgentPageBuilderHost {...address} agentId="agent-1">
        <AgentBuilderButton />
        {config(rootTitle, view)}
    </AgentPageBuilderHost>
)
const automation = (
    <OpenView view={automationView} params={{automationId: "sch-1", ...address, place: "pane"}} />
)
const PAGES = {
    workspace: <AutomationDetailScreen {...address} automationId="sch-1" />,
    agent: agentPage("Automations", automation),
    catalog: agentPage("Automations", <OpenView view={triggerCatalogView} params={{}} />),
    configuration: agentPage("Configuration", <OpenView view={skillView} params={{}} />),
    pane: config("Automations", automation),
}
const show = async (page: keyof typeof PAGES, title = "Weekday digest") => {
    render(
        <Provider store={createStore()}>
            <RightPaneHost>{PAGES[page]}</RightPaneHost>
        </Provider>,
    )
    return waitFor(
        () => {
            const header = document.querySelector<HTMLElement>("[data-slot=pane-view-header]")
            expect(header?.textContent).toContain(title)
            return within(header as HTMLElement)
        },
        {timeout: 10_000},
    )
}

it.each([
    ["workspace", "Weekday digest", "automation sch-1"],
    ["agent", "Weekday digest", "agent agent-1"],
    ["catalog", "Add an app trigger", "agent agent-1"],
    ["configuration", "Triage rules", "agent agent-1"],
] as const)(
    "%s page, %s: Ask opens and closes the Builder",
    async (page, title, subject) => {
        const header = await show(page, title)
        const ask = () => header.getByRole("button", {name: "Ask"})
        fireEvent.click(ask())
        expect((await screen.findByTestId("builder")).textContent).toBe(subject)
        expect(ask().getAttribute("aria-pressed")).toBe("true")
        fireEvent.click(ask())
        expect(ask().getAttribute("aria-pressed")).toBe("false")
    },
    20_000,
)

it("leaves it to the page's top bar on a narrower window", async () => {
    wide = false
    const header = await show("workspace")
    expect(header.queryByRole("button", {name: "Ask"})).toBeNull()
    expect(within(screen.getByTestId("title-row")).getByRole("button", {name: "Ask"})).toBeTruthy()
}, 20_000)

it("draws no Ask in a pane, whose page has none to give", async () => {
    const header = await show("pane")
    expect(header.queryByRole("button", {name: "Ask"})).toBeNull()
}, 20_000)
