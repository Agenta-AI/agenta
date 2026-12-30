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
const sessionPick = vi.hoisted(() => ({show: vi.fn(), startNew: vi.fn()}))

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
    usePaneSessionPick: () => ({
        query: {data: undefined},
        session: null,
        show: sessionPick.show,
        startNew: sessionPick.startNew,
    }),
}))
vi.mock("@/features/builder-page/PaneSessionBar", () => ({PaneSessionBar: () => null}))
vi.mock("@/features/builder-page/PaneSessionList", () => ({PaneSessionList: () => null}))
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
    ViewStackHost: ({children}: {children: ReactNode}) => children,
    useViewStack: () => ({dirty: false}),
}))

import {AgentPane} from "@/features/builder-page/AgentPane"
import type {PaneTabRequest} from "@/features/builder-page/nextSteps"
import type {PaneSessionRequest} from "@/features/builder-page/paneSessionRequest"

const pane = (
    save: {toolCallId: string; revisionId: string} | null,
    guardRef: {current: unknown} = {current: null},
    more: {
        following?: boolean
        sessionRequest?: PaneSessionRequest | null
        tabRequest?: PaneTabRequest | null
    } = {},
) =>
    createElement(AgentPane, {
        ...more,
        agentId: "agent-a",
        builderSaveToolCallId: save?.toolCallId ?? null,
        builderSaveRevisionId: save?.revisionId ?? null,
        guardRef: guardRef as never,
        workspaceId: "w",
        projectId: "p",
    })

/** A segment takes the press, not the click. */
const pick = (name: RegExp) =>
    act(async () => void fireEvent.mouseDown(screen.getByRole("tab", {name}), {button: 0}))
/** The segment's "Changed by the builder" badge. */
const changed = (segment: string) =>
    document
        .querySelector(`[data-pane-segment="${segment}"]`)
        ?.textContent?.includes("Changed by") ?? false

afterEach(() => {
    cleanup()
    pin.mockClear()
    driveProps.provider = null
    driveProps.pane = null
    sessionPick.show.mockClear()
    sessionPick.startNew.mockClear()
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
        await pick(/Volumes/)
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
        await pick(/Automations/)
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
        await pick(/Automations/)
        guardRef.current.stack.closeAll.mockResolvedValue(false)
        await act(async () =>
            view.rerender(pane({toolCallId: "c1", revisionId: "rev-1"}, guardRef)),
        )
        expect(selected()).toMatch(/Automations/)
    })
})

describe("AgentPane follows a new test session", () => {
    const testSession = {project_id: "p", session_id: "s-test", name: "Summary of unread email"}
    const follow = (extra: Partial<PaneSessionRequest> = {}): PaneSessionRequest => ({
        agentId: "agent-a",
        session: testSession,
        focus: false,
        follow: true,
        ...extra,
    })
    const guard = (dirty = false) => ({
        current: {stack: {dirty, closeAll: vi.fn(async () => true)}, allowNext: vi.fn()},
    })
    const selected = () => screen.getByRole("tab", {selected: true}).textContent
    const sessionsDot = () => changed("sessions")

    it("shows the session in the Sessions tab while following", async () => {
        const guardRef = guard()
        const view = render(pane(null, guardRef))
        await act(async () =>
            view.rerender(pane(null, guardRef, {sessionRequest: follow(), following: true})),
        )
        expect(selected()).toMatch(/Sessions/)
        expect(sessionPick.show).toHaveBeenCalledWith(testSession)
        expect(sessionsDot()).toBe(false)
    })

    it("stays on the configuration and dots Sessions when following is off", async () => {
        const guardRef = guard()
        const view = render(pane(null, guardRef, {following: false}))
        await act(async () =>
            view.rerender(pane(null, guardRef, {sessionRequest: follow(), following: false})),
        )
        expect(selected()).toMatch(/Agent/)
        expect(sessionPick.show).not.toHaveBeenCalled()
        expect(sessionsDot()).toBe(true)
        // Opening Sessions clears the dot.
        await pick(/Sessions/)
        expect(sessionsDot()).toBe(false)
    })

    it("dots Sessions after a click in the pane 4 seconds ago", async () => {
        const guardRef = guard()
        const view = render(pane(null, guardRef))
        fireEvent.pointerDown(screen.getByTestId("builder-agent-pane"))
        await act(async () => view.rerender(pane(null, guardRef, {sessionRequest: follow()})))
        expect(selected()).toMatch(/Agent/)
        expect(sessionsDot()).toBe(true)
    })

    it("dots Sessions while a form has edits", async () => {
        const guardRef = guard(true)
        const view = render(pane(null, guardRef))
        await act(async () => view.rerender(pane(null, guardRef, {sessionRequest: follow()})))
        expect(selected()).toMatch(/Agent/)
        expect(sessionsDot()).toBe(true)
    })

    it("shows a session the person asked for, even after a recent click", async () => {
        const guardRef = guard()
        const view = render(pane(null, guardRef, {following: false}))
        fireEvent.pointerDown(screen.getByTestId("builder-agent-pane"))
        await act(async () =>
            view.rerender(
                pane(null, guardRef, {sessionRequest: follow({follow: false}), following: false}),
            ),
        )
        expect(selected()).toMatch(/Sessions/)
        expect(sessionPick.show).toHaveBeenCalledWith(testSession)
    })

    it("opens the tab that a next step asks for", async () => {
        const guardRef = guard()
        const view = render(pane(null, guardRef))
        const tabRequest = {agentId: "agent-a", tab: "access"} as const
        await act(async () => view.rerender(pane(null, guardRef, {tabRequest})))
        expect(selected()).toMatch(/Access/)
    })

    it("starts a new session for a request with no session", async () => {
        const guardRef = guard()
        const view = render(pane(null, guardRef))
        await act(async () =>
            view.rerender(
                pane(null, guardRef, {sessionRequest: follow({session: null, follow: false})}),
            ),
        )
        expect(selected()).toMatch(/Sessions/)
        expect(sessionPick.startNew).toHaveBeenCalledTimes(1)
    })

    it("keeps the Sessions tab and dots Agent on a save while following is off", async () => {
        const guardRef = guard()
        const view = render(pane(null, guardRef, {following: false}))
        await act(async () =>
            view.rerender(
                pane(null, guardRef, {sessionRequest: follow({follow: false}), following: false}),
            ),
        )
        await act(async () =>
            view.rerender(
                pane({toolCallId: "c1", revisionId: "rev-1"}, guardRef, {following: false}),
            ),
        )
        expect(selected()).toMatch(/Sessions/)
        expect(changed("agent")).toBe(true)
    })
})
