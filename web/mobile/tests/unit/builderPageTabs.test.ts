// @vitest-environment jsdom
/**
 * The builder tabs of the builder page: the first tab from a builder
 * result, the page context or the browser link; the dot of a later result; the closed-tab
 * memory; the cap of 50; closing the active tab; the address; storage per chat; the row fit
 * with "N more"; the 10 second rule; and the changed sections.
 */
import {createElement, type ReactNode} from "react"

import {act, renderHook} from "@testing-library/react"
import type {UIMessage} from "ai"
import {createStore, Provider} from "jotai"
import {afterEach, describe, expect, it, vi} from "vitest"

import {
    applyAddressTab,
    activateBuilderTab,
    builderTabKey,
    builderTabsStorageKey,
    clearChangedSection,
    closeBuilderTab,
    EMPTY_BUILDER_TABS,
    followBuilderResult,
    followBuilderResults,
    MAX_BUILDER_TABS,
    nameBuilderTab,
    openBuilderTab,
    builderTabsAtomFamily,
    parseBuilderTabs,
    type BuilderTab,
    type BuilderTabsState,
} from "@/features/builder-page/builderTabs"
import {sectionsOfOperations} from "@/features/builder-page/changedSections"
import {followAction} from "@/features/builder-page/followBuilder"
import type {AgentResult} from "@/features/builder-page/paneAgent"
import {useBuilderTabs} from "@/features/builder-page/useBuilderTabs"

const router = vi.hoisted(() => ({replace: vi.fn(() => Promise.resolve(true))}))
vi.mock("next/router", () => ({useRouter: () => router}))

const agent = (id: string, name = id): BuilderTab => ({kind: "agent", id, name})

const result = (toolCallId: string, id: string, saved = true): AgentResult => ({
    toolCallId,
    agent: {id, name: id},
    saved,
    revisionId: null,
    changedSections: [],
})

/** Tabs as the browser stores them. */
const writeTabs = (sessionId: string, state: BuilderTabsState) =>
    window.localStorage.setItem(builderTabsStorageKey(sessionId), JSON.stringify(state))
const storedTabs = (sessionId: string) =>
    parseBuilderTabs(
        JSON.parse(window.localStorage.getItem(builderTabsStorageKey(sessionId)) ?? "null"),
    )
/** A fresh store per hook, so each test reads the browser storage again. */
const wrapper = ({children}: {children: ReactNode}) =>
    createElement(Provider, {store: createStore()}, children)

afterEach(() => {
    builderTabsAtomFamily.setShouldRemove(() => true)
    builderTabsAtomFamily.setShouldRemove(null)
    window.localStorage.clear()
    router.replace.mockClear()
})

describe("builder tabs", () => {
    it("opens the first builder result active with no dot, later ones with a dot", () => {
        let state = followBuilderResult(EMPTY_BUILDER_TABS, agent("lead-finder", "Lead finder"))
        expect(state.active).toBe("agent:lead-finder")
        expect(state.tabs[0].dot).toBe(false)
        state = followBuilderResult(state, agent("email-writer", "Email writer"))
        expect(state.active).toBe("agent:lead-finder")
        expect(state.tabs.map(builderTabKey)).toEqual(["agent:lead-finder", "agent:email-writer"])
        expect(state.tabs[1].dot).toBe(true)
    })

    it("marks an open tab that is not active, never the active one", () => {
        let state = followBuilderResult(EMPTY_BUILDER_TABS, agent("a"))
        state = followBuilderResult(state, agent("b"))
        state = activateBuilderTab(state, "agent:b")
        expect(state.tabs[1].dot).toBe(false)
        state = followBuilderResult(state, agent("b"))
        expect(state.tabs[1].dot).toBe(false)
        state = followBuilderResult(state, agent("a"))
        expect(state.tabs[0].dot).toBe(true)
    })

    it("does not reopen a closed tab by itself; the person can open it again", () => {
        let state = followBuilderResult(EMPTY_BUILDER_TABS, agent("a"))
        state = followBuilderResult(state, agent("b"))
        state = closeBuilderTab(state, "agent:b")
        expect(followBuilderResult(state, agent("b"))).toBe(state)
        state = openBuilderTab(state, agent("b"))
        expect(state.active).toBe("agent:b")
        expect(state.closed).toEqual([])
    })

    it("makes the nearest tab active when the active one closes, and none after the last", () => {
        let state = openBuilderTab(EMPTY_BUILDER_TABS, agent("a"))
        state = openBuilderTab(state, agent("b"))
        state = openBuilderTab(state, agent("c"))
        state = activateBuilderTab(state, "agent:b")
        state = closeBuilderTab(state, "agent:b")
        expect(state.active).toBe("agent:c")
        state = closeBuilderTab(state, "agent:c")
        expect(state.active).toBe("agent:a")
        state = closeBuilderTab(state, "agent:a")
        expect(state.active).toBeNull()
        expect(state.tabs).toEqual([])
    })

    it("keeps at most 50 tabs: the oldest tab that is not active closes", () => {
        let state = openBuilderTab(EMPTY_BUILDER_TABS, agent("first"))
        for (let i = 1; i < MAX_BUILDER_TABS; i++)
            state = followBuilderResult(state, agent(`a${i}`))
        expect(state.tabs).toHaveLength(MAX_BUILDER_TABS)
        state = followBuilderResult(state, agent("new"))
        expect(state.tabs).toHaveLength(MAX_BUILDER_TABS)
        expect(state.active).toBe("agent:first")
        expect(state.tabs.map(builderTabKey)).not.toContain("agent:a1")
        expect(state.tabs.map(builderTabKey)).toContain("agent:new")
    })

    it("opens the tab a shared link names", () => {
        const state = applyAddressTab(EMPTY_BUILDER_TABS, {kind: "agent", id: "x"})
        expect(state.active).toBe("agent:x")
        expect(applyAddressTab(state, {kind: "agent", id: "x"})).toBe(state)
    })
})

describe("builder results", () => {
    it("opens the first tab for the latest result, else the page context, and follows nothing old", () => {
        const fromResult = followBuilderResults(
            EMPTY_BUILDER_TABS,
            [result("c1", "a"), result("c2", "b")],
            {id: "ctx", name: "ctx"},
        )
        expect(fromResult.active).toBe("agent:b")
        expect(fromResult.tabs.map(builderTabKey)).toEqual(["agent:b"])
        expect(fromResult.followedToolCallIds).toEqual(["c1", "c2"])
        const fromContext = followBuilderResults(EMPTY_BUILDER_TABS, [], {id: "ctx", name: "ctx"})
        expect(fromContext.active).toBe("agent:ctx")
    })

    it("opens a new saved result with a dot, once, and skips unsaved results", () => {
        let state = followBuilderResults(EMPTY_BUILDER_TABS, [result("c1", "a")], null)
        const results = [result("c1", "a"), result("c2", "b", false), result("c3", "c")]
        state = followBuilderResults(state, results, null)
        expect(state.tabs.map(builderTabKey)).toEqual(["agent:a", "agent:c"])
        expect(state.tabs[1].dot).toBe(true)
        state = activateBuilderTab(state, "agent:c")
        state = activateBuilderTab(state, "agent:a")
        // The same messages again (a reload): no dot comes back.
        expect(followBuilderResults(state, results, null)).toBe(state)
    })

    it("follows each result once in a long chat", () => {
        const many = Array.from({length: 250}, (_, at) => result(`c${at}`, `a${at % 3}`))
        let state = followBuilderResults(EMPTY_BUILDER_TABS, many, null)
        state = activateBuilderTab(state, "agent:a0")
        expect(followBuilderResults(state, many, null)).toBe(state)
    })
})

describe("useBuilderTabs and the address", () => {
    const base = {
        sessionId: "chat-1",
        routeChatId: "chat-1",
        linkedAgentId: null,
        workspaceId: "w",
        projectId: "p",
    }
    const stored = () => {
        let state = openBuilderTab(EMPTY_BUILDER_TABS, agent("a"))
        state = openBuilderTab(state, agent("b"))
        writeTabs("chat-1", activateBuilderTab(state, "agent:a"))
    }

    it("a link with a tab wins over the stored active tab", () => {
        stored()
        const hook = renderHook(() => useBuilderTabs({...base, tab: "agent:b"}), {wrapper})
        expect(hook.result.current.state.active).toBe("agent:b")
        expect(router.replace).not.toHaveBeenCalled()
    })

    it("an address with no tab shows the stored active tab", () => {
        stored()
        renderHook(() => useBuilderTabs({...base, tab: undefined}), {wrapper})
        expect(router.replace).toHaveBeenCalledWith(
            "/w/w/p/p/builder/chat-1?tab=agent%3Aa",
            undefined,
            {shallow: true},
        )
    })

    it("a chat whose messages name no agent opens the agent the browser linked it to", () => {
        const hook = renderHook(
            () =>
                useBuilderTabs({
                    ...base,
                    routeChatId: null,
                    linkedAgentId: "linked",
                    tab: undefined,
                }),
            {wrapper},
        )
        // History still loading: no tab yet.
        act(() => hook.result.current.onMessagesChanged([]))
        expect(hook.result.current.state.active).toBeNull()
        const hello = {id: "u1", role: "user", parts: [{type: "text", text: "hello"}]} as UIMessage
        act(() => hook.result.current.onMessagesChanged([hello]))
        expect(hook.result.current.state.active).toBe("agent:linked")
    })

    it("closing the last tab clears the tab from the address, so a reload does not reopen it", () => {
        writeTabs("chat-1", openBuilderTab(EMPTY_BUILDER_TABS, agent("a")))
        const hook = renderHook(() => useBuilderTabs({...base, tab: "agent:a"}), {wrapper})
        act(() => hook.result.current.close("agent:a"))
        expect(router.replace).toHaveBeenLastCalledWith("/w/w/p/p/builder/chat-1", undefined, {
            shallow: true,
        })
        expect(storedTabs("chat-1").closed).toEqual(["agent:a"])
    })
})

describe("builder tab storage", () => {
    it("keeps tabs per chat, survives a reload, and reads nothing for another chat", () => {
        let state = followBuilderResult(EMPTY_BUILDER_TABS, agent("a", "Lead finder"))
        state = followBuilderResult(state, agent("b", "Email writer"))
        state = activateBuilderTab(state, "agent:b")
        createStore().set(builderTabsAtomFamily("chat-1"), state)
        expect(storedTabs("chat-1")).toEqual(state)
        expect(createStore().get(builderTabsAtomFamily("chat-2"))).toEqual(EMPTY_BUILDER_TABS)
    })

    it("keeps each chat's tabs for this visit when storage refuses", () => {
        const state = openBuilderTab(EMPTY_BUILDER_TABS, agent("a"))
        const refuse = [
            vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
                throw new Error("blocked")
            }),
            vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
                throw new Error("blocked")
            }),
        ]
        const store = createStore()
        const tabsAtom = builderTabsAtomFamily("chat-blocked")
        // Mounted, then another chat, then back: the atom reads storage again on each mount.
        let stop = store.sub(tabsAtom, () => undefined)
        store.set(tabsAtom, state)
        stop()
        stop = store.sub(tabsAtom, () => undefined)
        expect(store.get(tabsAtom)).toEqual(state)
        stop()
        refuse.forEach((spy) => spy.mockRestore())
    })

    it("reads a broken value as no tabs", () => {
        window.localStorage.setItem(builderTabsStorageKey("chat-broken"), "{not json")
        const store = createStore()
        const stop = store.sub(builderTabsAtomFamily("chat-broken"), () => undefined)
        expect(store.get(builderTabsAtomFamily("chat-broken"))).toEqual(EMPTY_BUILDER_TABS)
        stop()
        const read = parseBuilderTabs({
            tabs: [
                {kind: "thing", id: "x"},
                {kind: "agent", id: "a"},
            ],
            active: "nope",
        })
        expect(read.tabs.map(builderTabKey)).toEqual(["agent:a"])
        expect(read.active).toBe("agent:a")
    })
})

describe("follow the builder: the 10 second rule", () => {
    const at = (seconds: number) => ({
        paneTab: "sessions" as const,
        target: "agent" as const,
        now: 100_000 + seconds * 1000,
        lastPointerDown: 100_000,
        dirty: false,
        following: true,
    })
    it("keeps the view and marks the Agent pane tab after a click 9 seconds ago", () => {
        expect(followAction<"agent" | "sessions">(at(9))).toBe("dot")
    })

    it("shows the Agent pane tab when the last click was 11 seconds ago, or never", () => {
        expect(followAction<"agent" | "sessions">(at(11))).toBe("show")
        expect(followAction<"agent" | "sessions">({...at(0), lastPointerDown: null})).toBe("show")
    })

    it("keeps an open form with edits, and does nothing when the Agent pane tab shows", () => {
        expect(followAction<"agent" | "sessions">({...at(60), dirty: true})).toBe("dot")
        expect(followAction<"agent" | "sessions">({...at(60), paneTab: "agent"})).toBe("none")
    })

    it("only marks the pane tab while following is off", () => {
        expect(followAction<"agent" | "sessions">({...at(60), following: false})).toBe("dot")
        expect(
            followAction<"agent" | "sessions">({
                ...at(60),
                lastPointerDown: null,
                following: false,
            }),
        ).toBe("dot")
        expect(
            followAction<"agent" | "sessions">({...at(60), paneTab: "agent", following: false}),
        ).toBe("none")
    })
})

describe("useBuilderTabs follows a new save of the active agent", () => {
    const saveOf = (id: string, toolCallId: string) =>
        ({
            id: `m-${toolCallId}`,
            role: "assistant",
            parts: [
                {
                    type: "tool-edit_agent_config",
                    toolCallId,
                    state: "output-available",
                    input: {},
                    output: {
                        status: "committed",
                        agent: {id, name: id},
                        revision: {id: `rev-${toolCallId}`, version: "2"},
                    },
                },
            ],
        }) as unknown as UIMessage

    it("reports a save made in this visit, not the saves the chat loaded with", () => {
        const hook = renderHook(() =>
            useBuilderTabs({
                sessionId: "chat-f",
                routeChatId: "chat-f",
                tab: undefined,
                linkedAgentId: null,
                workspaceId: "w",
                projectId: "p",
            }),
        )
        act(() => hook.result.current.onMessagesChanged([saveOf("a", "c1")]))
        expect(hook.result.current.state.active).toBe("agent:a")
        expect(hook.result.current.activeSaveToolCallId).toBeNull()
        act(() => hook.result.current.onMessagesChanged([saveOf("a", "c1"), saveOf("b", "c2")]))
        expect(hook.result.current.activeSaveToolCallId).toBeNull()
        act(() =>
            hook.result.current.onMessagesChanged([
                saveOf("a", "c1"),
                saveOf("b", "c2"),
                saveOf("a", "c3"),
            ]),
        )
        expect(hook.result.current.activeSaveToolCallId).toBe("c3")
        expect(hook.result.current.activeSaveRevisionId).toBe("rev-c3")
    })
})

describe("release QA bug 4: a save that opens the first tab", () => {
    const user = {id: "u1", role: "user", parts: [{type: "text", text: "add a line"}]}
    const saveOf = (id: string, toolCallId: string) =>
        ({
            id: `m-${toolCallId}`,
            role: "assistant",
            parts: [
                {
                    type: "tool-edit_agent_config",
                    toolCallId,
                    state: "output-available",
                    input: {
                        operations: [
                            {
                                operation: "set",
                                target: ["parameters", "agent", "instructions", "agents_md"],
                                value: "x",
                            },
                        ],
                    },
                    output: {
                        status: "committed",
                        agent: {id, name: id},
                        revision: {id: `rev-${toolCallId}`, version: "2"},
                    },
                },
            ],
        }) as unknown as UIMessage
    const props = {
        sessionId: "chat-q",
        routeChatId: "chat-q",
        tab: undefined,
        linkedAgentId: null,
        workspaceId: "w",
        projectId: "p",
    }

    it("marks the changed sections and reports the save when a fresh save opens the tab", () => {
        const hook = renderHook(() => useBuilderTabs(props), {wrapper})
        act(() => hook.result.current.onMessagesChanged([user as unknown as UIMessage]))
        expect(hook.result.current.state.tabs).toEqual([])
        act(() =>
            hook.result.current.onMessagesChanged([
                user as unknown as UIMessage,
                saveOf("a", "c1"),
            ]),
        )
        expect(hook.result.current.state.active).toBe("agent:a")
        expect(hook.result.current.state.tabs[0].changedSections).toEqual(["instructions"])
        expect(hook.result.current.activeSaveToolCallId).toBe("c1")
        expect(hook.result.current.activeSaveRevisionId).toBe("rev-c1")
    })

    it("marks nothing for the saves a chat loads with (a reload)", () => {
        const hook = renderHook(() => useBuilderTabs(props), {wrapper})
        act(() =>
            hook.result.current.onMessagesChanged([
                user as unknown as UIMessage,
                saveOf("a", "c1"),
            ]),
        )
        expect(hook.result.current.state.active).toBe("agent:a")
        expect(hook.result.current.state.tabs[0].changedSections).toBeUndefined()
        expect(hook.result.current.activeSaveToolCallId).toBeNull()
    })

    it("does not hand a save to another agent's tab, also after coming back", () => {
        const hook = renderHook(() => useBuilderTabs(props), {wrapper})
        act(() => hook.result.current.onMessagesChanged([user as unknown as UIMessage]))
        act(() =>
            hook.result.current.onMessagesChanged([
                user as unknown as UIMessage,
                saveOf("a", "c1"),
            ]),
        )
        expect(hook.result.current.activeSaveToolCallId).toBe("c1")
        act(() => {
            hook.result.current.open(agent("b"))
        })
        expect(hook.result.current.activeSaveToolCallId).toBeNull()
        act(() => {
            hook.result.current.activate("agent:a")
        })
        expect(hook.result.current.activeSaveToolCallId).toBeNull()
    })
})

describe("Changed by the builder (task 41.2)", () => {
    const T = ["parameters", "agent"]
    it("names the panel section of the first segment of each operation target", () => {
        expect(
            sectionsOfOperations([
                {operation: "set", target: [...T, "instructions", "agents_md"], value: "x"},
                {operation: "set", target: [...T, "llm"], value: {}},
                {operation: "add_item", target: [...T, "skills"], value: {}},
                {operation: "remove_item", target: [...T, {list: "tools", key: "gmail"}]},
                {operation: "add_item", target: [...T, "mcps"], value: {}},
                {operation: "set", target: [...T, "instructions", "extra"], value: "y"},
                {operation: "set", target: [...T, "sandbox", "kind"], value: "local"},
            ]),
        ).toEqual(["instructions", "model-harness", "skills", "tools", "mcp", "advanced"])
        expect(
            sectionsOfOperations([
                {operation: "set", target: [...T, "runner", "permissions", "default"]},
                {operation: "set", target: [...T, "sandbox", "credentials"]},
                {operation: "set", target: [...T, "harness", "kind"]},
            ]),
        ).toEqual(["permissions", "secrets", "model-harness"])
        expect(sectionsOfOperations([{target: [...T, "harness", "permissions"]}])).toEqual([
            "advanced",
        ])
        // A whole runner or sandbox spans two sections.
        expect(sectionsOfOperations([{target: [...T, "runner"]}])).toEqual([
            "permissions",
            "advanced",
        ])
        expect(sectionsOfOperations([{target: [...T, "sandbox"]}])).toEqual(["secrets", "advanced"])
        expect(sectionsOfOperations(undefined)).toEqual([])
    })

    it("marks the changed sections of a saved edit on its tab, until each is opened", () => {
        let state = followBuilderResults(EMPTY_BUILDER_TABS, [result("c1", "a")], null)
        state = followBuilderResults(
            state,
            [result("c1", "a"), {...result("c2", "a"), changedSections: ["instructions"]}],
            null,
        )
        state = followBuilderResults(
            state,
            [
                result("c1", "a"),
                {...result("c2", "a"), changedSections: ["instructions"]},
                {...result("c3", "a"), changedSections: ["skills", "instructions"]},
            ],
            null,
        )
        expect(state.tabs[0].changedSections).toEqual(["instructions", "skills"])
        state = clearChangedSection(state, "agent:a", "instructions")
        expect(state.tabs[0].changedSections).toEqual(["skills"])
        state = clearChangedSection(state, "agent:a", "skills")
        expect(state.tabs[0].changedSections).toBeUndefined()
    })
})

describe("the name of an automation tab", () => {
    it("is the automation's own, and stays when it is deleted", () => {
        const opened = openBuilderTab(EMPTY_BUILDER_TABS, {kind: "automation", id: "a1", name: ""})
        const named = nameBuilderTab(opened, "automation:a1", "Weekday digest")
        expect(named.tabs[0].name).toBe("Weekday digest")
        expect(nameBuilderTab(named, "automation:a1", "Weekday digest")).toBe(named)
        // A link opens it with no name; the automation is gone.
        const again = openBuilderTab(named, {kind: "automation", id: "a1", name: ""})
        expect(nameBuilderTab(again, "automation:a1", "").tabs[0].name).toBe("Weekday digest")
    })
})
