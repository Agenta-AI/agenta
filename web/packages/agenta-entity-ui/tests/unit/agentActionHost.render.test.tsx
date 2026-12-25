/** The rename and archive dialogs of every agent menu: what they write, and that a failure closes them. */
import {act} from "react"

import {QueryClient, QueryClientProvider} from "@tanstack/react-query"
import {createStore, Provider} from "jotai"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

const {api, toast} = vi.hoisted(() => ({
    api: {archive: vi.fn(), update: vi.fn()},
    toast: {show: vi.fn(), dismiss: vi.fn()},
}))
vi.mock("@agenta/entities/workflow", () => ({
    archiveWorkflow: api.archive,
    updateWorkflow: api.update,
    unarchiveWorkflow: vi.fn(),
}))
vi.mock("@agenta/ui/pane", async (original) => ({
    ...(await original<object>()),
    usePaneToast: () => toast,
}))

import {AgentActionHost} from "../../src/agent/AgentActionHost"
import {AgentActionsMenu} from "../../src/agent/AgentActionsMenu"
import {useAgentActions} from "../../src/agent/useAgentActions"

import {byText, change, click, findByText, keyDown, waitFor} from "./domHelpers"

globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
}

const agent = {id: "wf-1", name: "Support triage"}
const Menu = () => {
    const {rename, remove} = useAgentActions()
    return (
        <>
            <button onClick={() => rename(agent)}>open rename</button>
            <button onClick={() => remove(agent)}>open archive</button>
        </>
    )
}

let root: Root
let host: HTMLDivElement
beforeEach(async () => {
    Object.assign(globalThis, {IS_REACT_ACT_ENVIRONMENT: true})
    vi.resetAllMocks()
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
    await act(async () =>
        root.render(
            <QueryClientProvider client={new QueryClient()}>
                <Provider store={createStore()}>
                    <Menu />
                    <AgentActionsMenu agent={agent} />
                    <AgentActionHost />
                </Provider>
            </QueryClientProvider>,
        ),
    )
})
afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
})

const gone = (selector: string) =>
    waitFor(() => expect(document.querySelector(selector)).toBeNull())
const renameTo = async (name: string) => {
    await click(byText("open rename"))
    await change(await findByText("", "[role=dialog] input"), name)
    await click(byText("Rename"))
}

describe("rename", () => {
    it("saves the trimmed name, and stays busy until the write settles", async () => {
        let settle = () => {}
        api.update.mockReturnValue(new Promise<void>((resolve) => (settle = resolve)))
        await renameTo("  Support EU ")
        expect(api.update).toHaveBeenCalledWith("", {id: "wf-1", name: "Support EU"})
        expect(document.querySelector("[role=dialog] [aria-busy=true]")).toBeTruthy()
        await act(async () => settle())
        await gone("[role=dialog]")
    })

    it("closes with no write for a blank name", async () => {
        await renameTo("  ")
        await gone("[role=dialog]")
        expect(api.update).not.toHaveBeenCalled()
    })

    it("a failed save closes it, and Retry writes the same name", async () => {
        api.update.mockRejectedValueOnce(new Error("down"))
        await renameTo("Support EU")
        await gone("[role=dialog]")
        await act(async () => toast.show.mock.calls[0][0].action.onSelect())
        expect(api.update).toHaveBeenCalledTimes(2)
        expect(api.update).toHaveBeenLastCalledWith("", {id: "wf-1", name: "Support EU"})
    })
})

describe("archive", () => {
    it("names the agent, and a failure closes it behind a toast with Retry", async () => {
        api.archive.mockRejectedValueOnce(new Error("down"))
        await click(byText("open archive"))
        expect(await findByText("Archive Support triage?")).toBeTruthy()
        await click(byText("Archive"))
        await gone("[role=alertdialog]")
        expect(toast.show).toHaveBeenCalledWith(
            expect.objectContaining({kind: "error", text: "Could not archive this agent."}),
        )
        await act(async () => toast.show.mock.calls[0][0].action.onSelect())
        expect(api.archive).toHaveBeenCalledTimes(2)
    })

    it("opens again after a cancel", async () => {
        await click(byText("open archive"))
        await click(await findByText("Cancel"))
        await gone("[role=alertdialog]")
        await click(byText("open archive"))
        expect(await findByText("Archive Support triage?")).toBeTruthy()
        expect(api.archive).not.toHaveBeenCalled()
    })
})

describe("from the agent's menu", () => {
    it.each([
        ["Rename", "[role=dialog]"],
        ["Archive agent", "[role=alertdialog]"],
    ])("%s gives the focus back to the menu's button", async (item, dialog) => {
        const trigger = await findByText("", '[aria-label="Agent actions"]')
        await act(async () => trigger.focus())
        await keyDown(trigger, "Enter")
        await click(await findByText(item, "[role=menuitem]"))
        await waitFor(() => expect(document.querySelector("[role=menu]")).toBeNull())
        expect(document.querySelector(dialog)?.contains(document.activeElement)).toBe(true)
        await click(await findByText("Cancel"))
        await gone(dialog)
        await waitFor(() => expect(document.activeElement).toBe(trigger))
    })
})
