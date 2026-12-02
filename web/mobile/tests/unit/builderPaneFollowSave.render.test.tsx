// @vitest-environment jsdom
/**
 * The builder page pane pins a builder save even when it mounts after the save's
 * result arrived (the save opened the tab, or the tab opened while the builder saved). The pin is
 * what the pane shows (useConfigurationRevision); the live check covers the shown text.
 */
import {createElement, type ReactNode} from "react"

import {act, cleanup, fireEvent, render, screen} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

const pin = vi.hoisted(() => vi.fn())
const driveProps = vi.hoisted(() => ({provider: null as unknown, pane: null as unknown}))

vi.mock("@/features/agent-pages/useConfigurationRevision", () => ({
    useConfigurationRevision: () => ({revisionId: "rev-0", pin, failed: false, retry: vi.fn()}),
}))
vi.mock("@/features/chat/ConfigPane", () => ({ConfigPane: () => null}))
vi.mock("@/features/chat/DrillInBridgeProvider", () => ({
    DrillInBridgeProvider: ({children}: {children: ReactNode}) => children,
}))
vi.mock("@/features/chat/useTriggerTestRun", () => ({useTriggerTestRun: () => undefined}))
vi.mock("@/features/context/useProjectPermission", () => ({
    useProjectPermissionState: () => ({pending: false, allowed: true}),
}))
vi.mock("@/features/agent-pages/PageViewStackGuard", () => ({PageViewStackGuard: () => null}))
vi.mock("@/features/agent-layout/AccessTab", () => ({AccessTab: () => null}))
vi.mock("@/features/agent-layout/AutomationsTab", () => ({AutomationsTab: () => null}))
vi.mock("@/features/agent-layout/ChannelsTab", () => ({ChannelsTab: () => null}))
vi.mock("@/features/builder-page/PaneSessions", () => ({
    PaneSessions: () => null,
    usePaneSessionPick: () => ({query: {data: undefined}}),
}))
vi.mock("@/features/builder-page/PaneSessionBar", () => ({PaneSessionBar: () => null}))
vi.mock("@agenta/entity-ui/drive", async () => {
    const paneOpen = (await import("jotai")).atom(false)
    return {
        DriveSessionProvider: ({children, ...props}: {children: ReactNode}) => {
            driveProps.provider = props
            return children
        },
        SessionFilesPane: (props: unknown) => {
            driveProps.pane = props
            return null
        },
        sessionFilesPaneOpenAtomFamily: () => paneOpen,
    }
})
vi.mock("@agenta/ui/view-stack", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@agenta/ui/view-stack")>()),
    DrawerViewChrome: () => null,
    ViewStackHost: ({children}: {children: ReactNode}) => children,
    useViewStack: () => ({dirty: false}),
}))

import {AgentPane} from "@/features/builder-page/AgentPane"

const pane = (
    save: {toolCallId: string; revisionId: string} | null,
    guardRef: {current: unknown} = {current: null},
) =>
    createElement(AgentPane, {
        agentId: "agent-a",
        builderSaveToolCallId: save?.toolCallId ?? null,
        builderSaveRevisionId: save?.revisionId ?? null,
        guardRef: guardRef as never,
        workspaceId: "w",
        projectId: "p",
    })

afterEach(() => {
    cleanup()
    pin.mockClear()
    driveProps.provider = null
    driveProps.pane = null
})

describe("AgentPane follows a builder save", () => {
    it("pins a save that arrived before the pane mounted", () => {
        render(pane({toolCallId: "c1", revisionId: "rev-1"}))
        expect(pin).toHaveBeenCalledWith("rev-1")
    })

    it("pins a save that arrives while the pane is open, once", () => {
        const view = render(pane(null))
        expect(pin).not.toHaveBeenCalled()
        act(() => view.rerender(pane({toolCallId: "c1", revisionId: "rev-1"})))
        act(() => view.rerender(pane({toolCallId: "c1", revisionId: "rev-1"})))
        expect(pin).toHaveBeenCalledTimes(1)
        expect(pin).toHaveBeenCalledWith("rev-1")
    })
})

describe("AgentPane Drives tab", () => {
    it("shows the agent's own drives, not the builder chat's session files", async () => {
        render(pane(null))
        await act(async () => fireEvent.click(screen.getByRole("tab", {name: /Drives/})))
        expect(driveProps.provider).toEqual({
            sessionId: "",
            artifactId: "agent-a",
            revisionId: "rev-0",
        })
        expect(driveProps.pane).toMatchObject({sessionId: "", scope: "builder-page:agent-a"})
    })
})

describe("AgentPane auto-follow with an open view", () => {
    const guard = (closes: boolean) => ({
        current: {stack: {dirty: false, closeAll: vi.fn(async () => closes)}, allowNext: vi.fn()},
    })
    const selected = () => screen.getByRole("tab", {selected: true}).textContent

    it("closes the open clean view, then shows Agent", async () => {
        const guardRef = guard(true)
        const view = render(pane(null, guardRef))
        await act(async () => fireEvent.click(screen.getByRole("tab", {name: /Automations/})))
        expect(selected()).toMatch(/Automations/)
        await act(async () =>
            view.rerender(pane({toolCallId: "c1", revisionId: "rev-1"}, guardRef)),
        )
        expect(guardRef.current.stack.closeAll).toHaveBeenCalledTimes(2)
        expect(selected()).toMatch(/Agent/)
    })

    it("stays on the tab when the view refuses to close", async () => {
        const guardRef = guard(true)
        const view = render(pane(null, guardRef))
        await act(async () => fireEvent.click(screen.getByRole("tab", {name: /Automations/})))
        guardRef.current.stack.closeAll.mockResolvedValue(false)
        await act(async () =>
            view.rerender(pane({toolCallId: "c1", revisionId: "rev-1"}, guardRef)),
        )
        expect(selected()).toMatch(/Automations/)
    })
})
