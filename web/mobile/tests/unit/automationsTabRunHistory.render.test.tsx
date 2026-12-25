// @vitest-environment jsdom
/**
 * Where an automation opens. "Run history" in a row's menu opens the automation with its history
 * on top, so Back returns to the automation. A builder tab always shows its automation.
 */
import {render} from "@testing-library/react"
import {beforeEach, describe, expect, it, vi} from "vitest"

const stack = vi.hoisted(() => ({depth: 0, open: vi.fn()}))
const list = vi.hoisted(() => ({props: null as null | {onOpenRuns: (row: {id: string}) => void}}))
vi.mock("@agenta/automation-ui", () => ({
    AutomationList: (props: typeof list.props) => {
        list.props = props
        return null
    },
    useAgentAutomations: () => ({load: {}, references: {}}),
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
        const tab = <AutomationTabRoot automationId="auto-1" workspaceId="w1" projectId="p1" />
        const {rerender} = render(tab)
        expect(stack.open).toHaveBeenCalledTimes(1)
        stack.depth = 1
        rerender(<AutomationTabRoot automationId="auto-1" workspaceId="w1" projectId="p1" />)
        expect(stack.open).toHaveBeenCalledTimes(1)
        stack.depth = 0
        rerender(<AutomationTabRoot automationId="auto-1" workspaceId="w1" projectId="p1" />)
        expect(stack.open).toHaveBeenCalledTimes(2)
    })
})
