// @vitest-environment jsdom
/**
 * "Swap with the chat" and "Open in a new tab" (design D10): the swap opens the Builder panel on
 * the same chat before it navigates to a new empty session of the agent; the carets show their
 * items, only on an agent tab in the pane and on every Builder panel.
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
import {openInNewTab, swapToAgent} from "../../src/features/builder/swapToAgent"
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

/** Radix opens its menu on a primary pointer down; jsdom has no PointerEvent. */
const openCaret = (caret: HTMLElement) =>
    act(() => {
        caret.dispatchEvent(
            new MouseEvent("pointerdown", {bubbles: true, cancelable: true, button: 0}),
        )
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

    it("opens a new tab under the app's base path", () => {
        const open = vi.spyOn(window, "open").mockReturnValue(null)
        openInNewTab("/w/w1/p/p1/agents/agent-1")
        expect(open).toHaveBeenCalledWith("/m/w/w1/p/p1/agents/agent-1", "_blank", "noopener")
        open.mockRestore()
    })
})

describe("pane caret", () => {
    it("shows only on an agent tab", () => {
        expect(showsPaneSplitMenu({kind: "agent", id: "a", name: ""})).toBe(true)
        expect(showsPaneSplitMenu({kind: "settings", id: "builder", name: ""})).toBe(false)
        expect(showsPaneSplitMenu({kind: "files", id: "chat", name: ""})).toBe(false)
        expect(showsPaneSplitMenu({kind: "automation", id: "x", name: ""})).toBe(false)
        expect(showsPaneSplitMenu(null)).toBe(false)
    })

    it("lists the swap and the agent's new tab", async () => {
        const onSwap = vi.fn()
        const onOpenInNewTab = vi.fn()
        render(
            <PaneSplitMenu
                agentName="Email Summary"
                onSwap={onSwap}
                onOpenInNewTab={onOpenInNewTab}
            />,
        )
        const caret = screen.getByRole("button", {name: "Swap or open in a new tab"})
        openCaret(caret)
        const items = await screen.findAllByRole("menuitem")
        expect(items.map((item) => item.textContent)).toEqual([
            "Swap with the chat",
            "Open Email Summary in a new tab",
        ])
        fireEvent.click(items[0])
        expect(onSwap).toHaveBeenCalled()
    })
})

describe("Builder panel caret", () => {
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
        openCaret(screen.getByRole("button", {name: "Swap or open in a new tab"}))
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

    it("has no caret while the panel picks its chat", () => {
        header(null)
        expect(screen.queryByRole("button", {name: "Swap or open in a new tab"})).toBeNull()
    })
})
