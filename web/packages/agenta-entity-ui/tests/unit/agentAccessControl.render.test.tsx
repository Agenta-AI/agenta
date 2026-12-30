/** The access button of a header: what it says, when it reads, and the way to the dialog. */
import {act, type ReactNode} from "react"

import type {AgentSharingState} from "@agenta/entities/sharing"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeAll, beforeEach, expect, it, vi} from "vitest"

import {AgentAccessControl} from "../../src/sharing/AgentAccessControl"
import type {AgentPrivacyProps} from "../../src/sharing/AgentPrivacyPanel"

import {byText, click, findByText} from "./domHelpers"

const alice = {user_id: "u-alice", email: "alice@acme.com", name: "Alice Martin"}
const members = {
    list: [],
    search: "",
    onSearch: () => undefined,
    status: "ready" as const,
    onRetry: () => undefined,
}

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
let root: Root
beforeEach(() => {
    root = createRoot(document.body.appendChild(document.createElement("div")))
})
afterEach(() => {
    act(() => root.unmount())
    document.body.innerHTML = ""
})

const show = (
    over: Partial<AgentSharingState> = {},
    extra: Partial<AgentPrivacyProps> = {},
    status: "private" | "project" | "unknown" = "project",
) => {
    const props: AgentPrivacyProps = {
        agentId: "agent-1",
        agentName: "Support triage",
        projectName: "Acme support",
        load: {
            kind: "ready",
            value: {
                state: {
                    policy: {visibility: "project", owner_user_id: alice.user_id},
                    owner_is_active: true,
                    my_role: "owner",
                    can_take_ownership: false,
                    ...over,
                },
                disclosure: null,
            },
        },
        owner: alice,
        members,
        onSetVisibility: async () => "ok",
        onTransfer: async () => "ok",
        onTakeOwnership: async () => "ok",
        ...extra,
    }
    const reads = vi.fn()
    const Reader = ({children}: {children: (props: AgentPrivacyProps) => ReactNode}) => {
        reads()
        return children(props)
    }
    act(() =>
        root.render(
            <AgentAccessControl status={status} read={(content) => <Reader>{content}</Reader>} />,
        ),
    )
    return reads
}

it("says the status of the list row, and reads nothing until it opens", async () => {
    const reads = show()
    expect(byText("Shared", "button")).toBeTruthy()
    expect(reads).not.toHaveBeenCalled()
    await click(byText("Shared", "button"))
    expect(reads).toHaveBeenCalled()
    expect(document.body.textContent).toContain(
        "Everyone in Acme support can see and use it. Chats",
    )
    expect(byText("Alice Martin (you), owner")).toBeTruthy()
})

it("does not name a status it could not read", async () => {
    show({}, {load: {kind: "error", title: "Could not load access", onRetry: vi.fn()}}, "unknown")
    await click(byText("Access", "button"))
    expect(byText("Could not load access.")).toBeTruthy()
    expect(byText("Retry", "button")).toBeTruthy()
})

it("the owner changes it in the dialog", async () => {
    show()
    await click(byText("Shared", "button"))
    await click(byText("Change", "button"))
    expect(document.querySelector("[role=alertdialog]")).toBeTruthy()
    await click(byText("Done", "button"))
    expect(document.querySelector("[role=radio]")).toBeFalsy()
})

it("a member who does not own the agent has no Change", async () => {
    show({my_role: "viewer"})
    await click(byText("Shared", "button"))
    expect(byText("Alice Martin, owner")).toBeTruthy()
    expect(byText("Change", "button")).toBeFalsy()
})

it("a refused Take ownership opens the dialog with the reason", async () => {
    show(
        {
            policy: {visibility: "project", owner_user_id: null},
            my_role: "viewer",
            can_take_ownership: true,
        },
        {owner: null, onTakeOwnership: async () => "conflict"},
    )
    await click(byText("Shared", "button"))
    await click(byText("Take ownership", "button"))
    expect(
        await findByText("Access changed while this was open. Check it and try again."),
    ).toBeTruthy()
})
