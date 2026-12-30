/**
 * The composed identity: a read-only host offers no edits, and a rename reaches the write.
 */
import {renderToStaticMarkup} from "react-dom/server"
import {beforeEach, describe, expect, it, vi} from "vitest"

const renames = vi.hoisted(() => ({calls: [] as [string, string][]}))

vi.mock("../../src/agent/useAgentActions", () => ({
    useRenameAgent: () => async (id: string, name: string) => {
        renames.calls.push([id, name])
        return true
    },
}))

const {AgentIdentity} = await import("../../src/agent/AgentIdentity")
const {createRoot} = await import("react-dom/client")
const {act} = await import("react")

beforeEach(() => {
    renames.calls = []
})

describe("AgentIdentity", () => {
    it("drops both edits when the host asks for a read-only identity", () => {
        const html = renderToStaticMarkup(
            <AgentIdentity workflowId="wf-1" name="Support" editable={false} />,
        )
        expect(html).toContain("Support")
        expect(html).not.toContain('aria-label="Change agent icon"')
        expect(html).not.toContain('aria-label="Rename agent"')
    })

    it("commits a rename typed into the inline field", async () => {
        const host = document.createElement("div")
        document.body.appendChild(host)
        const root = createRoot(host)
        await act(async () => {
            root.render(<AgentIdentity workflowId="wf-1" name="Support triage" />)
        })

        const pencil = host.querySelector<HTMLButtonElement>('button[aria-label="Rename agent"]')
        await act(async () => {
            pencil?.click()
        })

        const input = host.querySelector<HTMLInputElement>('input[aria-label="Agent name"]')
        expect(input).not.toBeNull()
        const setValue = Object.getOwnPropertyDescriptor(
            window.HTMLInputElement.prototype,
            "value",
        )?.set
        await act(async () => {
            setValue?.call(input, "Billing triage")
            input?.dispatchEvent(new Event("input", {bubbles: true}))
        })
        await act(async () => {
            input?.dispatchEvent(new KeyboardEvent("keydown", {key: "Enter", bubbles: true}))
        })

        expect(renames.calls).toEqual([["wf-1", "Billing triage"]])
        root.unmount()
        host.remove()
    })
})
