// @vitest-environment jsdom
/**
 * Where an automation opens. "Run history" in a row's menu opens the automation with its history
 * on top, so Back returns to the automation. A builder tab always shows its automation.
 */
import {render} from "@testing-library/react"
import {beforeEach, describe, expect, it, vi} from "vitest"

const stack = vi.hoisted(() => ({depth: 0, open: vi.fn()}))
const read = vi.hoisted(() => ({automations: [] as unknown[], isLoading: false}))
const list = vi.hoisted(() => ({props: null as null | {onOpenRuns: (row: {id: string}) => void}}))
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

beforeEach(() => {
    stack.depth = 0
    stack.open.mockClear()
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
