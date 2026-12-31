// @vitest-environment jsdom
/**
 * "Swap with the chat" and "Open in a new tab" (design D10): the swap opens the Builder panel on
 * the same chat before it navigates to a new empty session of the agent; the new tab's link names
 * the chat. The Expand icons show the menu, only on an agent tab in the pane and on every Builder
 * panel, on a hover or a keyboard focus of the icon.
 */
import {sessionFilesPaneOpenAtomFamily} from "@agenta/entity-ui/drive"
import {act, cleanup, fireEvent, render, screen, waitFor} from "@testing-library/react"
import {createStore} from "jotai"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

import {
    agentPanelStateAtomFamily,
    panelStateKey,
} from "../../src/features/agent-layout/agentPanelState"
import {readBuilderChats} from "../../src/features/builder/builderChatLink"
import {BuilderHeader} from "../../src/features/builder/BuilderHeader"
import {readLastShownChat} from "../../src/features/builder/lastShownChat"
import {openAgentInNewTab, openInNewTab, swapToAgent} from "../../src/features/builder/swapToAgent"
import {PaneSplitMenu, showsPaneSplitMenu} from "../../src/features/builder-page/PaneSplitMenu"

const pushed = vi.hoisted(() => ({paths: [] as string[]}))
vi.mock("next/router", () => {
    const router = {
        basePath: "/m",
        push: async (path: string) => {
            pushed.paths.push(path)
            return true
        },
        replace: async (path: string) => {
            pushed.paths.push(path)
            return true
        },
    }
    return {default: {...router, router}, useRouter: () => router}
})
vi.mock("next/link", () => ({
    default: ({href, children, ...rest}: {href: string; children: React.ReactNode}) => (
        <a href={href} {...rest}>
            {children}
        </a>
    ),
}))

/** A mouse pointer event; jsdom has no PointerEvent, so React reads `pointerType` off a MouseEvent. */
const mouse = (el: HTMLElement, type: string, init: MouseEventInit = {}) =>
    act(() => {
        const event = new MouseEvent(type, {bubbles: true, cancelable: true, ...init})
        Object.defineProperty(event, "pointerType", {value: "mouse"})
        el.dispatchEvent(event)
    })
// React builds enter and leave from `pointerover` and `pointerout`.
const hover = (el: HTMLElement, type: "pointerEnter" | "pointerLeave") =>
    mouse(el, type === "pointerEnter" ? "pointerover" : "pointerout", {
        relatedTarget: type === "pointerEnter" ? null : document.body,
    })

// Radix measures its menu content.
globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
} as unknown as typeof ResizeObserver

beforeEach(() => {
    pushed.paths = []
    window.localStorage.clear()
})
afterEach(cleanup)

const chat = {userId: "u1", projectId: "p1", agentId: "agent-1", chatId: "chat-1"}

describe("swapToAgent", () => {
    it("opens the panel on the chat, links it, then opens a new session of the agent", async () => {
        const store = createStore()
        store.set(sessionFilesPaneOpenAtomFamily("agent-1"), true)
        await swapToAgent({store, workspaceId: "w1", ...chat})
        expect(store.get(agentPanelStateAtomFamily(panelStateKey("u1", "p1"))).content).toBe(
            "builder",
        )
        expect(readLastShownChat("u1", "p1")).toEqual({
            subject: "agent-1",
            builderSessionId: "chat-1",
        })
        expect(readBuilderChats("u1", "p1", "agent-1")).toEqual(["chat-1"])
        // An open Files pane of the agent would hide the Builder panel.
        expect(store.get(sessionFilesPaneOpenAtomFamily("agent-1"))).toBe(false)
        await waitFor(() => expect(pushed.paths).toHaveLength(1))
        expect(pushed.paths[0]).toMatch(/^\/w\/w1\/p\/p1\/sessions\/[^/?]+\?agent=agent-1$/)
    })

    it("keeps the page when the open form's question is answered no", async () => {
        const store = createStore()
        await swapToAgent({
            store,
            workspaceId: "w1",
            ...chat,
            chatId: "chat-2",
            confirm: async () => false,
        })
        expect(store.get(agentPanelStateAtomFamily(panelStateKey("u1", "p1"))).content).toBeNull()
        expect(readBuilderChats("u1", "p1", "agent-1")).toEqual([])
        expect(pushed.paths).toEqual([])
    })

    it("opens the agent in a new tab on the same chat, and leaves this page as it is", () => {
        const open = vi.spyOn(window, "open").mockReturnValue(null)
        const store = createStore()
        openAgentInNewTab({store, workspaceId: "w1", ...chat})
        expect(open).toHaveBeenCalledWith(
            "/m/w/w1/p/p1/agents/agent-1?open=playground&builderChat=chat-1",
            "_blank",
            "noopener",
        )
        // The new tab reads the stored panel state and the chat link.
        expect(store.get(agentPanelStateAtomFamily(panelStateKey("u1", "p1"))).content).toBe(
            "builder",
        )
        expect(readBuilderChats("u1", "p1", "agent-1")).toEqual(["chat-1"])
        expect(pushed.paths).toEqual([])
        open.mockRestore()
    })

    it("opens a new tab under the app's base path", () => {
        const open = vi.spyOn(window, "open").mockReturnValue(null)
        openInNewTab("/w/w1/p/p1/agents/agent-1")
        expect(open).toHaveBeenCalledWith("/m/w/w1/p/p1/agents/agent-1", "_blank", "noopener")
        open.mockRestore()
    })
})

describe("pane icon menu", () => {
    it("shows only on an agent tab", () => {
        expect(showsPaneSplitMenu({kind: "agent", id: "a", name: ""})).toBe(true)
        expect(showsPaneSplitMenu({kind: "settings", id: "builder", name: ""})).toBe(false)
        expect(showsPaneSplitMenu({kind: "files", id: "chat", name: ""})).toBe(false)
        expect(showsPaneSplitMenu({kind: "automation", id: "x", name: ""})).toBe(false)
        expect(showsPaneSplitMenu(null)).toBe(false)
    })

    it("lists the swap and the agent's new tab, with no caret", async () => {
        const onSwap = vi.fn()
        render(
            <PaneSplitMenu agentName="Email Summary" onSwap={onSwap} onOpenInNewTab={vi.fn()}>
                <button type="button">Expand</button>
            </PaneSplitMenu>,
        )
        expect(screen.getAllByRole("button")).toHaveLength(1)
        hover(screen.getByRole("button", {name: "Expand"}), "pointerEnter")
        const items = await screen.findAllByRole("menuitem")
        expect(items.map((item) => item.textContent)).toEqual([
            "Swap with the chat",
            "Open Email Summary in a new tab",
        ])
        fireEvent.click(items[0])
        expect(onSwap).toHaveBeenCalled()
    })
})

describe("icon menu", () => {
    const pane = (onExpand = vi.fn()) =>
        render(
            <PaneSplitMenu agentName="Email Summary" onSwap={vi.fn()} onOpenInNewTab={vi.fn()}>
                <button type="button" onClick={onExpand}>
                    Expand
                </button>
            </PaneSplitMenu>,
        )

    it("opens while the mouse rests on the icon, keeps the icon's click, closes after a leave", async () => {
        const onExpand = vi.fn()
        pane(onExpand)
        const icon = screen.getByRole("button", {name: "Expand"})
        hover(icon, "pointerEnter")
        expect(await screen.findAllByRole("menuitem")).toHaveLength(2)
        hover(icon, "pointerLeave")
        await waitFor(() => expect(screen.queryAllByRole("menuitem")).toHaveLength(0))
        fireEvent.click(icon)
        expect(onExpand).toHaveBeenCalledTimes(1)
    })

    it("stays open while the mouse moves from the icon into the menu", async () => {
        pane()
        const icon = screen.getByRole("button", {name: "Expand"})
        hover(icon, "pointerEnter")
        const [first] = await screen.findAllByRole("menuitem")
        hover(icon, "pointerLeave")
        hover(first.closest("[role=menu]") as HTMLElement, "pointerEnter")
        await new Promise((resolve) => setTimeout(resolve, 300))
        expect(screen.getAllByRole("menuitem")).toHaveLength(2)
    })

    it("opens on keyboard focus of the icon, and the down arrow moves into it", async () => {
        const matches = Element.prototype.matches
        const spy = vi.spyOn(Element.prototype, "matches").mockImplementation(function (
            this: Element,
            selector: string,
        ) {
            return selector === ":focus-visible" ? true : matches.call(this, selector)
        })
        pane()
        const icon = screen.getByRole("button", {name: "Expand"})
        act(() => icon.focus())
        const items = await screen.findAllByRole("menuitem")
        // The menu leaves the focus on the icon until the arrow key.
        expect(document.activeElement).toBe(icon)
        fireEvent.keyDown(icon, {key: "ArrowDown"})
        expect(document.activeElement).toBe(items[0])
        spy.mockRestore()
    })
})

describe("Builder panel icon menu", () => {
    const header = (openInBuilderHref: string | null) =>
        render(
            <BuilderHeader
                title="Email summary every morning"
                isHistory={false}
                menuRows={[]}
                onBack={() => undefined}
                onOpenChat={() => undefined}
                onOpenHistory={() => undefined}
                onNewChat={() => undefined}
                openInBuilderHref={openInBuilderHref}
                expand={{full: false, onToggle: () => undefined}}
                onClose={() => undefined}
            />,
        )

    const href = "/w/w1/p/p1/builder/chat-1?tab=agent%3Aagent-1"
    const menuOf = async () => {
        header(href)
        hover(screen.getByRole("button", {name: "Expand to full page"}), "pointerEnter")
        return screen.findAllByRole("menuitem")
    }

    it("swaps back to the builder page on the same chat", async () => {
        const items = await menuOf()
        expect(items.map((item) => item.textContent)).toEqual([
            "Swap with the chat",
            "Open the builder in a new tab",
        ])
        fireEvent.click(items[0])
        await waitFor(() => expect(pushed.paths).toEqual([href]))
    })

    it("opens the builder page on the same chat in a new tab", async () => {
        const open = vi.spyOn(window, "open").mockReturnValue(null)
        const items = await menuOf()
        fireEvent.click(items[1])
        expect(open).toHaveBeenCalledWith(`/m${href}`, "_blank", "noopener")
        expect(pushed.paths).toEqual([])
        open.mockRestore()
    })

    it("has no menu while the panel picks its chat", async () => {
        header(null)
        hover(screen.getByRole("button", {name: "Expand to full page"}), "pointerEnter")
        await new Promise((resolve) => setTimeout(resolve, 300))
        expect(screen.queryAllByRole("menuitem")).toHaveLength(0)
    })
})
