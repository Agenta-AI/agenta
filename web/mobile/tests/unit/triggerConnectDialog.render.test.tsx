// @vitest-environment jsdom
/** Connecting an app for a trigger: the form keeps what was typed, and says at its top why it failed. */
import {TriggerConnectDialog} from "@agenta/entity-ui/gatewayTrigger"
import {cleanup, fireEvent, render, screen} from "@testing-library/react"
import {afterEach, expect, it, vi} from "vitest"

vi.mock("@agenta/entities/gatewayTrigger", async (original) => ({
    ...(await original<typeof import("@agenta/entities/gatewayTrigger")>()),
    createTriggerConnection: vi.fn().mockRejectedValue(new Error("refused")),
    useTriggerConnectionsQuery: () => ({connections: []}),
}))
vi.stubGlobal(
    "ResizeObserver",
    class {
        observe() {}
        unobserve() {}
        disconnect() {}
    },
)
afterEach(cleanup)

it("starts in the name, and shows a failure over the fields", async () => {
    const onClose = vi.fn()
    render(
        <TriggerConnectDialog
            integration={{key: "zendesk", name: "Zendesk", authSchemes: ["OAUTH2", "API_KEY"]}}
            onClose={onClose}
            onConnected={vi.fn()}
        />,
    )
    const name = screen.getByRole("textbox", {name: /Name/})
    expect(document.activeElement).toBe(name)
    fireEvent.change(name, {target: {value: "Acme Zendesk"}})
    fireEvent.click(screen.getByRole("button", {name: "Connect"}))
    const failure = await screen.findByText("Could not connect to Zendesk.")
    expect(failure.compareDocumentPosition(name)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    expect(screen.getByDisplayValue("Acme Zendesk")).toBe(name)
    fireEvent.click(screen.getByRole("button", {name: "Cancel"}))
    expect(onClose).toHaveBeenCalledTimes(1)
})
