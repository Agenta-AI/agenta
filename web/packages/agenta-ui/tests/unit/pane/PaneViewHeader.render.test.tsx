// @vitest-environment jsdom
import {useState} from "react"

import {act, cleanup, fireEvent, render, screen, waitFor} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import {
    PaneInnerView,
    PaneRoot,
    PaneShell,
    PaneViewHeader,
    type PaneCrumb,
} from "../../../src/shell/pane"

import {crumb, here, renderInPane} from "./paneTestUtils"

afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
})

const crumbs = (...names: string[]): PaneCrumb[] =>
    names.map((name, index) => ({
        key: name,
        title: {kind: "text", text: name},
        onSelect: index < names.length - 1 ? vi.fn() : undefined,
    }))

describe("PaneViewHeader", () => {
    it("names the current view and goes to a level above", async () => {
        const path = crumbs("Agent", "Zendesk")
        renderInPane(<PaneViewHeader crumbs={path} onBack={() => undefined} />)
        await here("Zendesk")
        fireEvent.click(crumb("Agent"))
        expect(path[0]?.onSelect).toHaveBeenCalledOnce()
        expect(screen.getByRole("button", {name: "Back to Agent"})).toBeTruthy()
    })

    it("a cut title in a menu says its full name in a tooltip on keyboard focus", async () => {
        vi.stubGlobal(
            "ResizeObserver",
            class {
                observe() {}
                unobserve() {}
                disconnect() {}
            },
        )
        const name = "Refund of a late order from last month"
        const title = {kind: "menu", text: name, label: "Switch chat", children: null} as const
        renderInPane(<PaneViewHeader crumbs={[{key: "chat", title}]} />)
        const button = screen.getByRole("button", {name: "Switch chat"})
        const cut = vi.spyOn(Element.prototype, "scrollWidth", "get").mockReturnValue(0)
        act(() => button.focus())
        await new Promise((resolve) => setTimeout(resolve, 20))
        expect(screen.queryByRole("tooltip")).toBeNull()
        act(() => button.blur())
        cut.mockReturnValue(500)
        act(() => button.focus())
        expect((await screen.findByRole("tooltip")).textContent).toContain(name)
        cut.mockRestore()
    })

    it("folds the middle levels of a long path; the first and the last stay", () => {
        renderInPane(<PaneViewHeader crumbs={crumbs("Agent", "Automations", "Digest", "Run")} />, {
            kind: "docked",
            size: "regular",
        })
        expect(crumb("Agent")).toBeTruthy()
        expect(screen.queryByText("Automations")).toBeNull()
        expect(screen.getByRole("button", {name: "Show the levels between"})).toBeTruthy()
    })

    it("a narrow pane shows three levels, and folds the first ones of a longer path", () => {
        const narrow = {kind: "docked", size: "narrow"} as const
        renderInPane(<PaneViewHeader crumbs={crumbs("Agent", "Secrets", "KEY")} />, narrow)
        expect(crumb("Agent")).toBeTruthy()
        cleanup()
        renderInPane(
            <PaneViewHeader crumbs={crumbs("Agent", "Automations", "Digest", "Run")} />,
            narrow,
        )
        expect(screen.queryByText("Agent")).toBeNull()
        expect(crumb("Digest")).toBeTruthy()
        expect(screen.getByRole("button", {name: "Show the levels between"})).toBeTruthy()
    })

    it("folds the first level when the current title is cut", () => {
        const cut = vi.spyOn(Element.prototype, "scrollWidth", "get").mockReturnValue(500)
        renderInPane(<PaneViewHeader crumbs={crumbs("Agent", "Integrations", "Zendesk")} />, {
            kind: "docked",
            size: "regular",
        })
        cut.mockRestore()
        expect(screen.queryByText("Agent")).toBeNull()
        expect(crumb("Integrations")).toBeTruthy()
        expect(screen.getByText("Zendesk")).toBeTruthy()
    })

    it("a narrow pane keeps one action; the others go in the menu", () => {
        const action = (key: string) =>
            ({key, label: key, icon: null, display: "icon", onSelect: () => undefined}) as const
        renderInPane(
            <PaneViewHeader
                crumbs={crumbs("Agent")}
                actions={[action("Run"), action("Duplicate")]}
            />,
            {kind: "docked", size: "narrow"},
        )
        expect(screen.getByRole("button", {name: "Run"})).toBeTruthy()
        expect(screen.queryByRole("button", {name: "Duplicate"})).toBeNull()
        expect(screen.getByRole("button", {name: "More actions"})).toBeTruthy()
    })

    it("an inner view puts its header in the place of the segments, and Escape leaves it", async () => {
        const onBack = vi.fn()
        const view = (open: boolean) => (
            <PaneRoot segments={<p>segments</p>}>
                {open ? (
                    <PaneInnerView crumbs={crumbs("Channels", "Slack")} onBack={onBack}>
                        <p>slack body</p>
                    </PaneInnerView>
                ) : null}
            </PaneRoot>
        )
        renderInPane(view(true))
        expect(screen.queryByText("segments")).toBeNull()
        // A run in the view takes Escape first, on the document.
        const stopRun = vi.fn((event: KeyboardEvent) => event.preventDefault())
        document.addEventListener("keydown", stopRun, {once: true})
        fireEvent.keyDown(screen.getByText("slack body"), {key: "Escape"})
        await new Promise((resolve) => setTimeout(resolve, 5))
        expect(stopRun).toHaveBeenCalledOnce()
        expect(onBack).not.toHaveBeenCalled()
        fireEvent.keyDown(screen.getByText("slack body"), {key: "Escape"})
        await waitFor(() => expect(onBack).toHaveBeenCalledOnce())
        cleanup()
        renderInPane(view(false))
        expect(screen.getByText("segments")).toBeTruthy()
    })

    it("with a view open, Escape in its header or in the pane's bar leaves the view first", async () => {
        const onBack = vi.fn()
        const onFrame = vi.fn()
        const pane = (open: boolean) => (
            <div onKeyDown={(event) => !event.defaultPrevented && onFrame()}>
                <PaneShell layout={{kind: "docked", size: "regular"}} bar={<button>tab</button>}>
                    <PaneRoot>
                        {open ? (
                            <PaneInnerView crumbs={crumbs("Channels", "Slack")} onBack={onBack}>
                                <p>slack body</p>
                            </PaneInnerView>
                        ) : null}
                    </PaneRoot>
                </PaneShell>
            </div>
        )
        const {rerender} = render(pane(true))
        fireEvent.keyDown(screen.getByText("tab"), {key: "Escape"})
        await waitFor(() => expect(onBack).toHaveBeenCalledTimes(1))
        fireEvent.keyDown(screen.getByRole("button", {name: "Back to Channels"}), {key: "Escape"})
        await waitFor(() => expect(onBack).toHaveBeenCalledTimes(2))
        rerender(pane(false))
        fireEvent.keyDown(screen.getByText("tab"), {key: "Escape"})
        expect(onFrame).toHaveBeenCalled()
        expect(onBack).toHaveBeenCalledTimes(2)
    })

    it("the ··· that a pick turns off stays, off, and gets the focus back", async () => {
        vi.stubGlobal(
            "ResizeObserver",
            class {
                observe() {}
                unobserve() {}
                disconnect() {}
            },
        )
        const Header = () => {
            const [busy, setBusy] = useState(false)
            return (
                <PaneViewHeader
                    crumbs={crumbs("Agent", "Skill")}
                    menu={busy ? [] : [{key: "p", label: "Publish", onSelect: () => setBusy(true)}]}
                    menuDisabledReason={busy ? "Publishing" : undefined}
                />
            )
        }
        renderInPane(<Header />)
        const more = screen.getByRole("button", {name: "More actions"})
        fireEvent.keyDown(more, {key: "Enter"})
        fireEvent.click(await screen.findByRole("menuitem", {name: "Publish"}))
        await waitFor(() => expect(document.activeElement).toBe(more))
        expect(more.getAttribute("aria-disabled")).toBe("true")
        fireEvent.keyDown(more, {key: "Enter"})
        expect(screen.queryByRole("menu")).toBeNull()
    })

    it("a ··· menu that was open when it turned off stays closed when it is on again", async () => {
        vi.stubGlobal(
            "ResizeObserver",
            class {
                observe() {}
                unobserve() {}
                disconnect() {}
            },
        )
        const menu = [{key: "p", label: "Publish", onSelect: () => undefined}]
        const header = (reason?: string) => (
            <PaneShell layout={{kind: "page"}}>
                <PaneViewHeader
                    crumbs={crumbs("Agent", "Skill")}
                    menu={menu}
                    menuDisabledReason={reason}
                />
            </PaneShell>
        )
        const {rerender} = render(header())
        fireEvent.keyDown(screen.getByRole("button", {name: "More actions"}), {key: "Enter"})
        await screen.findByRole("menu")
        rerender(header("Publishing"))
        await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())
        rerender(header())
        expect(screen.queryByRole("menu")).toBeNull()
    })
})
