/**
 * Who may change an agent's access, and what happens to a change: a question first, one write,
 * and a Retry that sends the same write again.
 */
import {act, createElement} from "react"

import type {AgentSharingState} from "@agenta/entities/sharing"
import type {SharingWriteResult} from "@agenta/sessions-ui/sharing"
import {PaneShell, type PaneLoad} from "@agenta/ui/pane"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeAll, beforeEach, describe, expect, it, vi} from "vitest"

import {
    AgentPrivacyPanel,
    type AgentPrivacyProps,
    type AgentSharing,
} from "../../src/sharing/AgentPrivacyPanel"

import {byText, click, findByText} from "./domHelpers"

const alice = {user_id: "u-alice", email: "alice@acme.com", name: "Alice Martin"}

const state = (over: Partial<AgentSharingState> = {}): AgentSharingState => ({
    policy: {visibility: "project", owner_user_id: alice.user_id},
    owner_is_active: true,
    my_role: "owner",
    can_take_ownership: false,
    ...over,
})
const ready = (over: Partial<AgentSharingState> = {}): PaneLoad<AgentSharing> => ({
    kind: "ready",
    value: {state: state(over), disclosure: null},
})

beforeAll(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
    vi.stubGlobal(
        "ResizeObserver",
        class {
            observe() {}
            unobserve() {}
            disconnect() {}
        },
    )
})

let container: HTMLDivElement
let root: Root
beforeEach(() => {
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
})
afterEach(() => {
    act(() => root.unmount())
    document.body.innerHTML = ""
})

const render = (load: PaneLoad<AgentSharing>, extra: Partial<AgentPrivacyProps> = {}) => {
    const props: AgentPrivacyProps = {
        agentId: "agent-1",
        agentName: "Support triage",
        projectName: "Acme support",
        load,
        owner: alice,
        members: {
            list: [],
            search: "",
            onSearch: () => undefined,
            status: "ready",
            onRetry: () => undefined,
        },
        onSetVisibility: async () => "ok",
        onTransfer: async () => "ok",
        onTakeOwnership: async () => "ok",
        ...extra,
    }
    act(() =>
        root.render(
            createElement(
                PaneShell,
                {layout: {kind: "page"}, children: null},
                createElement(AgentPrivacyPanel, props),
            ),
        ),
    )
}

const choice = (label: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((radio) =>
        radio.textContent?.startsWith(label),
    )
const dialog = () => document.querySelector('[role="alertdialog"]')
const text = () => document.body.textContent ?? ""

const bob = {user_id: "u-bob", email: "bob@acme.com", name: "Bob Weber"}
const members = {
    list: [bob],
    search: "",
    onSearch: () => undefined,
    status: "ready" as const,
    onRetry: () => undefined,
}
const press = async (button: HTMLElement | undefined) => {
    act(() => button?.focus())
    await click(button)
}
const transferToBob = async () => {
    await press(byText("Transfer ownership", "button"))
    await click(document.querySelector("input"))
    await click(await findByText("", '[role="option"]'))
    await press(byText("Transfer", "button"))
    await click(dialog()?.querySelector("[data-slot=alert-dialog-footer] button:last-child"))
}
/** After the timers of a closed dialog, which move the focus too. */
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 60)))

describe("the focus after a control leaves", () => {
    it("Take ownership: the owner's own button", async () => {
        const free = {policy: {visibility: "project", owner_user_id: null}} as const
        const onTakeOwnership = vi.fn(async (): Promise<SharingWriteResult> => {
            render(ready())
            return "ok"
        })
        render(ready({...free, my_role: "viewer", can_take_ownership: true}), {onTakeOwnership})
        await press(byText("Take ownership"))
        await settle()
        expect(document.activeElement?.textContent).toBe("Transfer ownership")
    })

    it("Retry of the load: who can see the agent", async () => {
        render({kind: "error", title: "Could not load access", onRetry: () => render(ready())})
        await press(byText("Retry", "button"))
        await settle()
        expect(document.activeElement?.getAttribute("role")).toBe("radio")
    })

    it("a refused transfer: Transfer again", async () => {
        render(ready(), {members, onTransfer: async () => "invalid_grantee"})
        await transferToBob()
        await settle()
        expect(dialog()).toBeNull()
        expect(document.activeElement).toBe(byText("Transfer", "button"))
    })

    it("a finished transfer: the owner's section", async () => {
        const onTransfer = async (): Promise<SharingWriteResult> => {
            render(ready({my_role: "viewer"}), {owner: bob})
            return "ok"
        }
        render(ready(), {members, onTransfer})
        await transferToBob()
        await settle()
        expect(document.activeElement?.textContent).toMatch(/^Owner.*Bob Weber/)
    })
})

describe("AgentPrivacyPanel", () => {
    it("starts the toast with a capital letter when the agent has no name yet", async () => {
        render(ready(), {agentName: ""})
        await click(choice("Only me"))
        await click(byText("Make private"))
        await findByText("Your agent is now private.")
    })

    it("offers no transfer while the reader's own account loads", () => {
        render(ready(), {owner: null})
        expect(text()).toContain("Owner")
        expect(byText("Transfer ownership", "button")).toBeUndefined()
        render(ready())
        expect(byText("Transfer ownership", "button")).toBeTruthy()
    })

    it("lets only the owner change who sees the agent and transfer it", () => {
        render(ready())
        expect(choice("Only me")?.disabled).toBe(false)
        expect(byText("Transfer ownership")).toBeTruthy()

        render(ready({my_role: "viewer"}))
        expect(choice("Only me")?.disabled).toBe(true)
        expect(byText("Transfer ownership")).toBeUndefined()
        expect(text()).toContain("Only Alice Martin can make this agent private")
    })

    it.each([
        ["made by an API key", {policy: {visibility: "project", owner_user_id: null}}],
        ["whose owner left", {owner_is_active: false}],
    ] as const)("offers an agent %s to an admin only", (_, over) => {
        render(ready({...over, my_role: "viewer", can_take_ownership: true}))
        expect(byText("Take ownership")).toBeTruthy()
        expect(choice("Only me")?.disabled).toBe(true)

        render(ready({...over, my_role: "viewer"}))
        expect(byText("Take ownership")).toBeUndefined()
        expect(byText("No owner")).toBeUndefined()
    })

    it("asks before a change, and drops the question when the ownership is lost or unknown", async () => {
        const onSetVisibility = vi.fn(async (): Promise<SharingWriteResult> => "ok")
        render(ready(), {onSetVisibility})
        await click(choice("Only me"))
        expect(dialog()?.textContent).toContain("Make Support triage private?")

        for (const load of [
            {kind: "error", title: "Could not load access", onRetry: () => undefined} as const,
            ready({my_role: "viewer"}),
        ]) {
            render(load, {onSetVisibility})
            expect(dialog()).toBeNull()
            render(ready(), {onSetVisibility})
            expect(dialog()).toBeNull()
            await click(choice("Only me"))
        }
        expect(onSetVisibility).not.toHaveBeenCalled()
    })

    it("a change that did not save closes the question, and Retry sends the same change", async () => {
        const onSetVisibility = vi
            .fn<AgentPrivacyProps["onSetVisibility"]>()
            .mockResolvedValueOnce("failed")
            .mockResolvedValue("ok")
        render(ready(), {onSetVisibility})
        await click(choice("Only me"))
        await click(byText("Make private"))
        const retry = await findByText("Retry")
        expect(dialog()).toBeNull()
        await click(retry)
        await findByText("Support triage is now private.")
        expect(onSetVisibility.mock.calls).toEqual([["private"], ["private"]])
    })

    it("a refused change says why in the panel, and reads the state again", async () => {
        const onReload = vi.fn()
        render(ready(), {onSetVisibility: async () => "conflict", onReload})
        await click(choice("Only me"))
        await click(byText("Make private"))
        await findByText("Access changed while this was open. Check it and try again.")
        expect(onReload).toHaveBeenCalledOnce()
        expect(byText("Retry")).toBeUndefined()
    })

    it("a refused new owner stays in the picker with the reason, and a new transfer clears it", async () => {
        const onTransfer = vi.fn(async (): Promise<SharingWriteResult> => "invalid_grantee")
        render(ready(), {members, onTransfer})
        await transferToBob()
        await findByText("", '[role="alert"]')
        expect(text()).toContain("Bob Weber is no longer a member")
        // Off but focusable: the closed question gives the focus back to it.
        expect(byText("Transfer", "button")?.getAttribute("aria-disabled")).toBe("true")

        await click(byText("Cancel", "button"))
        await transferToBob()
        expect(onTransfer).toHaveBeenCalledTimes(2)
    })

    it("closes the transfer when the reader is no longer the owner", async () => {
        render(ready())
        await click(byText("Transfer ownership", "button"))
        expect(byText("Transfer ownership", "button")).toBeUndefined()
        render(ready({my_role: "viewer"}))
        render(ready())
        expect(byText("Transfer ownership", "button")).toBeTruthy()
    })

    it("offers no Retry for a change the server refuses each time", async () => {
        render(ready(), {onSetVisibility: async () => "not_shareable"})
        await click(choice("Only me"))
        await click(byText("Make private"))
        await findByText("Could not save your changes.")
        expect(byText("Retry")).toBeUndefined()
    })

    it("names an owner who is not in the roster by their id", async () => {
        render(ready({my_role: "viewer", can_take_ownership: true, owner_is_active: false}), {
            owner: null,
            onTakeOwnership: async () => "owner_active",
        })
        await click(byText("Take ownership"))
        await findByText("u-alice is a member of this project again, so you cannot take ownership.")
    })
})
