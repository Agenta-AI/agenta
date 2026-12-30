// @vitest-environment jsdom
/**
 * The page's stack guard asks before any navigation drops an open form with edits, Back and
 * Forward included, and on "Keep editing" after Back it returns the browser to the page's entry.
 */
import {act} from "react"

import {
    defineView,
    useViewForm,
    useViewStack,
    useViewTitle,
    ViewStackHost,
    type ViewStack,
} from "@agenta/ui/view-stack"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

const router = vi.hoisted(() => {
    const handlers = new Map<string, Set<(...args: unknown[]) => void>>()
    return {
        handlers,
        asPath: "/agents/a?view=configuration&tab=automations",
        push: vi.fn(async () => true),
        replace: vi.fn(async () => true),
        events: {
            on: (name: string, fn: (...args: unknown[]) => void) => {
                if (!handlers.has(name)) handlers.set(name, new Set())
                handlers.get(name)!.add(fn)
            },
            off: (name: string, fn: (...args: unknown[]) => void) => handlers.get(name)?.delete(fn),
            emit: () => undefined,
        },
    }
})
vi.mock("next/router", () => ({useRouter: () => router}))

const {PageViewStackGuard} = await import("@/features/agent-pages/PageViewStackGuard")
type PageViewStackGuardApi =
    import("@/features/agent-pages/PageViewStackGuard").PageViewStackGuardApi

const DirtyBody = () => {
    useViewTitle("Morning check")
    useViewForm({dirty: true, blocked: null, save: async () => true, leaveDescription: "Leave?"})
    return null
}
const dirtyView = defineView<Record<string, never>>({
    id: "test.dirty",
    apply: "on_save",
    Component: DirtyBody,
})

let stack: ViewStack
const Root = () => {
    stack = useViewStack()
    return null
}

/** Next calls the listeners and treats a throw as the abort. */
const start = (url: string, shallow = false) => {
    let aborted = false
    for (const fn of router.handlers.get("routeChangeStart") ?? []) {
        try {
            fn(url, {shallow})
        } catch {
            aborted = true
        }
    }
    return aborted
}
const button = (text: string) =>
    [...document.querySelectorAll("button")].find(
        (node) => (node.getAttribute("aria-label") ?? node.textContent) === text,
    )

let host: HTMLDivElement
let root: Root
let guardRef: {current: PageViewStackGuardApi | null}
beforeEach(async () => {
    ;(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true
    router.handlers.clear()
    router.push.mockClear()
    router.replace.mockClear()
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
    guardRef = {current: null}
    await act(async () =>
        root.render(
            <ViewStackHost>
                <PageViewStackGuard guardRef={guardRef} />
                <Root />
            </ViewStackHost>,
        ),
    )
    await act(async () => void stack.open(dirtyView, {}, {kind: "project"}))
})
afterEach(() => {
    act(() => root.unmount())
    host.remove()
    window.history.replaceState(null, "", "/")
})

describe("PageViewStackGuard", () => {
    it("lets Back go on with replace after Discard", async () => {
        window.history.replaceState(null, "", "/m/agents/a?view=configuration&tab=agent")
        await act(async () => {
            start("/m/agents/a?view=configuration&tab=agent", true)
        })
        await act(async () => button("Discard")!.click())
        expect(router.replace).toHaveBeenCalledWith(
            "/m/agents/a?view=configuration&tab=agent",
            undefined,
            {shallow: true},
        )
        expect(router.push).not.toHaveBeenCalled()
    })

    it("stops a link away from the page, asks, and goes on after Discard", async () => {
        let aborted = false
        await act(async () => {
            aborted = start("/m/settings")
        })
        expect(aborted).toBe(true)
        await act(async () => button("Discard")!.click())
        expect(router.push).toHaveBeenCalledWith("/m/settings", undefined, {shallow: false})
    })

    it("stops Back too, and on Keep editing puts the page's address back", async () => {
        // Back has moved the browser already, to a shallow tab entry of this page.
        window.history.replaceState(null, "", "/m/agents/a?view=configuration&tab=agent")
        let aborted = false
        await act(async () => {
            aborted = start("/m/agents/a?view=configuration&tab=agent", true)
        })
        expect(aborted).toBe(true)
        await act(async () => button("Keep editing")!.click())
        expect(router.push).toHaveBeenCalledWith(
            "/agents/a?view=configuration&tab=automations",
            undefined,
            {shallow: true},
        )
    })

    it("lets the page's own navigation through after allowNext", async () => {
        guardRef.current?.allowNext()
        let aborted = true
        await act(async () => {
            aborted = start("/m/agents/a?view=configuration&tab=agent", true)
        })
        expect(aborted).toBe(false)
        expect(router.push).not.toHaveBeenCalled()
        expect(router.replace).not.toHaveBeenCalled()
    })

    it.each(["a form with edits", "no form"])(
        "asks about a later form when a pass given over %s was never used",
        async (before) => {
            if (before === "no form") {
                await act(async () => void stack.closeAll())
                await act(async () => button("Discard")!.click())
                await act(async () => guardRef.current?.allowNext())
            } else {
                // Escape at the pane's root: the views close and no navigation follows.
                await act(
                    async () =>
                        void guardRef.current?.stack
                            .closeAll()
                            .then((left) => left && guardRef.current?.allowNext()),
                )
                await act(async () => button("Discard")!.click())
            }
            await act(async () => void stack.open(dirtyView, {}, {kind: "project"}))
            let aborted = false
            await act(async () => {
                aborted = start("/m/settings")
            })
            expect(aborted).toBe(true)
            expect(button("Keep editing")).toBeTruthy()
        },
    )
})
