import {
    ApprovalLostError,
    ApprovalNotPendingError,
    ApprovalNotResumedError,
} from "@agenta/entities/session"
import {act, cleanup, fireEvent, screen, waitFor, within} from "@testing-library/react"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

import type {DockAccess} from "../../../src/dock"
import type {PendingApproval} from "../../../src/model/approvals"

import {dockEntry, renderDocks} from "./renderDock"

const grant = vi.hoisted(() => ({eligible: true, alreadyAllowed: false, calls: [] as string[][]}))
vi.mock("../../../src/hooks/useAlwaysAllowTool", () => ({
    useAlwaysAllowTool: () => ({
        infoFor: () => ({eligible: grant.eligible, alreadyAllowed: grant.alreadyAllowed}),
        grantMany: (gates: {toolName: string}[]) => {
            const names = gates.map((gate) => gate.toolName)
            grant.calls.push(names)
            return names
        },
    }),
}))

// The agent's latest version, as the latest-revision query would answer it.
const versions = vi.hoisted(() => ({latest: undefined as number | undefined}))
vi.mock("../../../src/hooks/useChangeVersions", () => {
    const of = (base?: {version?: number}) => ({
        baseVersion: base?.version,
        latestVersion: base ? versions.latest : undefined,
        agentName: base ? "Support triage" : undefined,
    })
    return {
        useChangeVersions: of,
        useChangeVersionsMany: (bases: ({version?: number} | undefined)[]) => bases.map(of),
    }
})

const {ApprovalDock} = await import("../../../src/dock/approval")

const step = (id: string, command = `ls ${id}`): PendingApproval => ({
    approvalId: id,
    toolName: "bash",
    input: {command},
})

const change = (id: string): PendingApproval => ({
    approvalId: id,
    toolName: "edit_agent_config",
    input: {agent: "support-triage", base_revision_id: "rev-4", operations: []},
    changePreview: {
        applies: true,
        base: {id: "rev-4", version: "4"},
        operations: [{index: 0, applies: true}],
        changes: [
            {path: ["llm", "model"], operation_indexes: [0], kind: "changed", old: "a", new: "b"},
        ],
    },
})

interface Setup {
    approvals: PendingApproval[]
    access?: DockAccess
    composerHasDraft?: boolean
    asker?: {sessionName: string; ownerName: string; openSession: () => void}
    respond?: (id: string, approved: boolean, reason?: string) => Promise<void>
    respondAll?: (ids: string[], approved: boolean) => Promise<void>
}

const setup = ({
    approvals,
    access = {kind: "can-answer"},
    composerHasDraft = false,
    asker,
    respond = vi.fn(async () => undefined),
    respondAll = vi.fn(async () => undefined),
}: Setup) => {
    renderDocks([
        dockEntry("Approval", () => (
            <ApprovalDock
                approvals={approvals}
                respond={respond}
                respondAll={respondAll}
                entityId="rev-1"
                access={access}
                composerHasDraft={composerHasDraft}
                asker={asker}
            />
        )),
    ])
    return {respond, respondAll}
}

const dock = () => screen.getByRole("region", {name: /Approval/, hidden: true})
const slot = () => dock().parentElement!
const button = (name: string) => screen.queryByRole("button", {name})
const checkbox = () => screen.queryByRole("checkbox")

/** A respond whose answer the test settles by hand. */
const deferred = () => {
    let reject!: (error: Error) => void
    const respond = vi.fn(() => new Promise<void>((_, no) => (reject = no)))
    return {respond, fail: (error = new Error("network")) => act(async () => reject(error))}
}

beforeEach(() => {
    grant.eligible = true
    grant.alreadyAllowed = false
    grant.calls = []
    versions.latest = undefined
})
afterEach(() => {
    cleanup()
    vi.useRealTimers()
})

describe("answering", () => {
    it("closes at once on Approve, and a rejected answer brings the dock back with its banner", async () => {
        const {respond, fail} = deferred()
        setup({approvals: [step("a1")], respond})
        fireEvent.click(button("Approve")!)
        expect(respond).toHaveBeenCalledWith("a1", true)
        expect(slot().hasAttribute("inert")).toBe(true)

        await fail()
        await waitFor(() =>
            expect(screen.getByRole("alert").textContent).toContain("did not go through"),
        )
        expect(slot().hasAttribute("inert")).toBe(false)
    })

    it("keeps the Always allow choice after a failed Deny, and grants nothing", async () => {
        const {respond, fail} = deferred()
        setup({approvals: [step("a1")], respond})
        fireEvent.click(checkbox()!)
        fireEvent.click(button("Deny")!)
        expect(respond).toHaveBeenCalledWith("a1", false)
        await fail()
        await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy())
        expect(checkbox()!.getAttribute("aria-checked")).toBe("true")
        expect(grant.calls).toEqual([])
    })

    it("writes the grant only on Approve, before the answer, and says so when the answer fails", async () => {
        const {respond, fail} = deferred()
        setup({approvals: [step("a1")], respond})
        fireEvent.click(checkbox()!)
        fireEvent.click(button("Approve")!)
        expect(grant.calls).toEqual([["bash"]])
        await fail()
        await waitFor(() => expect(screen.getByText("Always allow is already saved.")).toBeTruthy())
        expect(checkbox()).toBeNull()
    })

    it("turns Approve to outline while the composer holds a draft", () => {
        setup({approvals: [step("a1")], composerHasDraft: true})
        expect(button("Approve")!.getAttribute("data-variant")).toBe("outline")
    })
})

describe("one step", () => {
    it("titles the ask, and its message box is one button that opens the other fields", () => {
        setup({
            approvals: [
                {
                    approvalId: "s1",
                    toolName: "send_note",
                    input: {text: "Release 4.12 is out.", channel: "#eng-releases"},
                },
            ],
        })
        expect(screen.queryByRole("button", {name: /See what changes/})).toBeNull()
        const box = screen.getByTestId("approval-message")
        expect(box.tagName).toBe("BUTTON")
        expect(box.textContent).toContain("Release 4.12 is out.")
        expect(box.getAttribute("aria-expanded")).toBe("false")
        fireEvent.click(box)
        expect(box.getAttribute("aria-expanded")).toBe("true")
        expect(within(box).getByText("#eng-releases")).toBeTruthy()
    })
})

describe("several steps", () => {
    it("answers only the row's id with its ✕, and the title and footer speak of the rest", async () => {
        const {respond, respondAll} = setup({approvals: [step("a1"), step("a2"), step("a3")]})
        expect(screen.getByText("Approve 3 steps")).toBeTruthy()
        fireEvent.click(screen.getAllByRole("button", {name: "Deny: Running a command"})[0])
        await act(async () => undefined)
        expect(respond).toHaveBeenCalledOnce()
        expect(respond).toHaveBeenCalledWith("a1", false)
        expect(respondAll).not.toHaveBeenCalled()
        expect(screen.getByText("Denied")).toBeTruthy()
        expect(screen.getByText("Approve 2 more steps")).toBeTruthy()

        fireEvent.click(button("Approve the rest")!)
        expect(respondAll).toHaveBeenCalledWith(["a2", "a3"], true)
    })

    it("draws each row's app Mark at mark-md in a radius-sm row, with no app name", () => {
        setup({approvals: [step("a1"), step("a2")]})
        const rows = screen.getByTestId("approval-steps").children
        for (const row of Array.from(rows)) {
            expect(row.className).toContain("rounded-sm")
            expect(row.querySelector("[data-slot=icon-tile]")?.getAttribute("data-size")).toBe("24")
        }
        // The tile already names the app, so a row shows only the step and what it sends.
        expect(Array.from(rows, (row) => row.textContent)).toEqual([
            "Running a commandls a1",
            "Running a commandls a2",
        ])
    })

    it("shows each row's own command, and a press opens all of it with the other fields", () => {
        const long = `echo ok\n${"\n".repeat(4100)}rm -rf /x`
        setup({
            approvals: [
                {
                    approvalId: "a1",
                    toolName: "bash",
                    input: {description: "Say ok", command: long},
                },
                step("a2", "npm test"),
            ],
        })
        const [first, second] = Array.from(screen.getByTestId("approval-steps").children)
        const box = within(first as HTMLElement).getByRole("button", {name: /echo ok/})
        expect(box.textContent).toBe("echo ok\nrm -rf /x")
        expect(second.textContent).toContain("npm test")
        fireEvent.click(box)
        expect(box.getAttribute("aria-expanded")).toBe("true")
        expect(box.textContent).toContain("Description: Say ok")
        // Each answer button reads its own command.
        const approve = within(second as HTMLElement).getByRole("button", {name: /^Approve/})
        const text = document.getElementById(approve.getAttribute("aria-describedby")!)
        expect(text?.textContent).toBe("npm test")
    })

    it("marks a row whose answer failed and keeps its ✕ ✓", async () => {
        const respond = vi.fn(async () => {
            throw new Error("network")
        })
        setup({approvals: [step("a1"), step("a2")], respond})
        const row = within(screen.getByTestId("approval-steps"))
        fireEvent.click(row.getAllByRole("button", {name: "Approve: Running a command"})[1])
        await waitFor(() => expect(screen.getByText("Not sent")).toBeTruthy())
        expect(row.getAllByRole("button", {name: "Approve: Running a command"})).toHaveLength(2)
    })
})

describe("Always allow", () => {
    it("is hidden without the edit right (no eligible tool)", () => {
        grant.eligible = false
        setup({approvals: [step("a1")]})
        expect(checkbox()).toBeNull()
        expect(button("Approve")).toBeTruthy()
    })

    it("is never offered on an agent change, or for another session", () => {
        setup({approvals: [change("c1")]})
        expect(checkbox()).toBeNull()
        cleanup()
        setup({
            approvals: [step("a1")],
            asker: {sessionName: "Weekly digest", ownerName: "Maya", openSession: () => undefined},
        })
        expect(checkbox()).toBeNull()
        expect(screen.getByText("Maya's session")).toBeTruthy()
    })
})

describe("Always allow on a phone", () => {
    it("is a switch row in the ··· sheet, with what it does under it", () => {
        const original = window.matchMedia
        window.matchMedia = ((query: string) => ({
            matches: query.includes("max-width"),
            media: query,
            addEventListener: () => {},
            removeEventListener: () => {},
        })) as unknown as typeof window.matchMedia
        setup({approvals: [step("a1")]})
        fireEvent.click(screen.getByRole("button", {name: "More options"}))
        const sheet = screen.getByTestId("dock-sheet")
        expect(within(sheet).getByRole("switch", {name: /Always allow this tool/})).toBeTruthy()
        expect(within(sheet).getByText("Asks before each use.")).toBeTruthy()
        window.matchMedia = original
    })
})

describe("who can answer", () => {
    it("read-only shows the lock line and no buttons or checkbox", () => {
        setup({approvals: [step("a1")], access: {kind: "read-only", line: "Waiting for Maya."}})
        expect(screen.getByText("Waiting for Maya.")).toBeTruthy()
        expect(button("Approve")).toBeNull()
        expect(button("Deny")).toBeNull()
        expect(checkbox()).toBeNull()
    })

    it("while access loads, the buttons are off and it says it is checking, never who owns it", () => {
        setup({approvals: [step("a1")], access: {kind: "checking"}})
        expect(screen.getByText("Checking who can answer")).toBeTruthy()
        expect((button("Approve") as HTMLButtonElement).disabled).toBe(true)
        expect((button("Deny") as HTMLButtonElement).disabled).toBe(true)
        expect(screen.queryByText(/Only the owner/)).toBeNull()
    })

    it("a failed check offers Try again in place of the answers", () => {
        const retry = vi.fn()
        setup({approvals: [step("a1")], access: {kind: "unknown", retry}})
        expect(button("Approve")).toBeNull()
        fireEvent.click(button("Try again")!)
        expect(retry).toHaveBeenCalledOnce()
    })
})

describe("docks that close on their own", () => {
    it("a change that can no longer save shows no buttons and denies itself with the reason after 2s", async () => {
        vi.useFakeTimers()
        versions.latest = 5
        const {respond} = setup({approvals: [change("c1")]})
        expect(screen.getByText(/Someone saved v5 after the builder read v4/)).toBeTruthy()
        expect(button("Don't save")).toBeNull()
        expect(respond).not.toHaveBeenCalled()
        await act(async () => vi.advanceTimersByTime(2000))
        expect(respond).toHaveBeenCalledWith("c1", false, expect.stringContaining("v5"))
    })

    it("an approval answered elsewhere ends, then leaves after 2s without another call", async () => {
        const respond = vi.fn(async () => {
            throw new ApprovalNotPendingError(undefined, true)
        })
        setup({approvals: [step("a1")], respond})
        fireEvent.click(button("Approve")!)
        await waitFor(() =>
            expect(screen.getByText(/answered this request in another place/)).toBeTruthy(),
        )
        expect(button("Approve")).toBeNull()
        expect(screen.queryByRole("alert")).toBeNull()
        expect(document.querySelector('[data-slot="badge"]')).toBeNull()
        await waitFor(() => expect(slot().hasAttribute("inert")).toBe(true), {timeout: 3000})
        expect(respond).toHaveBeenCalledOnce()
    })
})

describe("an answer that cannot continue the run", () => {
    const SAVED = "The answer is saved. Send your next message to retry the continuation."
    const LOST = "This approval was lost. Send a new message to continue."
    const rejecting = (error: Error) =>
        vi.fn(async () => {
            throw error
        })

    it.each([
        ["a step", [step("a1")], "Approve"],
        ["a change", [change("c1")], "Save"],
    ])("brings %s back and says that the answer is saved", async (_, approvals, label) => {
        setup({approvals, respond: rejecting(new ApprovalNotResumedError())})
        fireEvent.click(button(label)!)
        await waitFor(() => expect(screen.getByText(SAVED)).toBeTruthy())
        expect(slot().hasAttribute("inert")).toBe(false)
    })

    it("never says that a request with no saved row was answered elsewhere", async () => {
        setup({approvals: [step("a1")], respond: rejecting(new ApprovalLostError())})
        fireEvent.click(button("Approve")!)
        await waitFor(() => expect(screen.getByText(LOST)).toBeTruthy())
        expect(screen.queryByText(/in another place/)).toBeNull()
        expect(slot().hasAttribute("inert")).toBe(false)
    })

    it("stays open on a refusal that does not say the request ended", async () => {
        setup({approvals: [step("a1")], respond: rejecting(new ApprovalNotPendingError())})
        fireEvent.click(button("Approve")!)
        await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy())
        expect(screen.queryByText(/in another place/)).toBeNull()
        expect(slot().hasAttribute("inert")).toBe(false)
    })

    it("says so for one step of a batch, and keeps that step answered", async () => {
        setup({
            approvals: [step("a1"), step("a2"), step("a3")],
            respond: rejecting(new ApprovalNotResumedError()),
        })
        fireEvent.click(screen.getAllByRole("button", {name: "Approve: Running a command"})[0])
        await waitFor(() => expect(screen.getByText(SAVED)).toBeTruthy())
        expect(screen.getByText("Approved")).toBeTruthy()
        expect(screen.queryByText("Not sent")).toBeNull()
    })
})

describe("agent changes", () => {
    it("names the part under the agent's header, says who gets it, and saves with Save", () => {
        const {respond} = setup({approvals: [change("c1")]})
        expect(screen.getByRole("heading", {name: "Support triage"})).toBeTruthy()
        expect(screen.getByText("Change the model")).toBeTruthy()
        expect(screen.getByTestId("change-hint").textContent).toBe(
            "New chats with this agent use this change.",
        )
        fireEvent.click(button("Save")!)
        expect(respond).toHaveBeenCalledWith("c1", true)
    })

    it("names a part once when several changes touch it, and approves them together", () => {
        const {respondAll} = setup({approvals: [change("c1"), change("c2")]})
        expect(screen.getByText("Change the model")).toBeTruthy()
        expect(screen.getByTestId("change-hint").textContent).toBe(
            "New chats with this agent use these changes.",
        )
        fireEvent.click(button("Save")!)
        expect(respondAll).toHaveBeenCalledWith(["c1", "c2"], true)
    })

    it("keeps the agent in the title when the header names the asking session", () => {
        setup({
            approvals: [change("c1")],
            asker: {sessionName: "Weekly report", ownerName: "Dana", openSession: vi.fn()},
        })
        expect(screen.getByText("Change the model of Support triage")).toBeTruthy()
    })
})

describe("focus", () => {
    it("gives focus back to Show the full change when the dialog closes", async () => {
        const long = Array.from({length: 12}, (_, i) => `line ${i}`).join("\n")
        const approval = change("c1")
        approval.changePreview!.changes = [
            {path: ["prompt"], operation_indexes: [0], kind: "changed", old: "a", new: long},
        ]
        const {respond} = setup({approvals: [approval]})
        const show = screen.getByRole("button", {name: /Show the full change/})
        show.focus()
        fireEvent.click(show)
        const dialog = await screen.findByTestId("change-full")
        fireEvent.keyDown(dialog, {key: "Escape"})
        await waitFor(() => expect(screen.queryByTestId("change-full")).toBeNull())
        await waitFor(() => expect(document.activeElement).toBe(show))
        expect(respond).not.toHaveBeenCalled()
    })

    it("moves focus to the composer when the fold ends, while the answer is still in flight", async () => {
        const {respond} = deferred()
        const composer = document.createElement("textarea")
        document.body.append(composer)
        renderDocks(
            [
                dockEntry("Approval", () => (
                    <ApprovalDock
                        approvals={[step("a1")]}
                        respond={respond}
                        respondAll={vi.fn(async () => undefined)}
                        entityId="rev-1"
                        access={{kind: "can-answer"}}
                        composerHasDraft={false}
                    />
                )),
            ],
            {focusComposer: () => composer.focus()},
        )
        const deny = button("Deny")!
        deny.focus()
        fireEvent.click(deny)
        fireEvent.animationEnd(slot())
        await waitFor(() => expect(document.activeElement).toBe(composer))
        composer.remove()
    })
})

describe("another session", () => {
    it("offers Open session in place of Approve when the step has no name, and keeps Deny", () => {
        const openSession = vi.fn()
        setup({
            approvals: [{...step("a1"), toolName: ""}],
            asker: {sessionName: "Invoice follow-ups", ownerName: "Maya", openSession},
        })
        expect(button("Approve")).toBeNull()
        expect(button("Deny")).toBeTruthy()
        fireEvent.click(button("Open session")!)
        expect(openSession).toHaveBeenCalledOnce()
    })
})
