// @vitest-environment jsdom
import {useState} from "react"

import {cleanup, fireEvent, screen, waitFor} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import {PaneInnerView, PaneRoot, PaneViewHeader, type PaneCrumb} from "../../../src/shell/pane"

import {crumb, here, renderInPane} from "./paneTestUtils"

afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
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

    it("folds the middle levels of a long path; the first and the last stay", () => {
        renderInPane(<PaneViewHeader crumbs={crumbs("Agent", "Automations", "Digest", "Run")} />, {
            kind: "docked",
            size: "regular",
        })
        expect(crumb("Agent")).toBeTruthy()
        expect(screen.queryByText("Automations")).toBeNull()
        expect(screen.getByRole("button", {name: "Show the levels between"})).toBeTruthy()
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
})
