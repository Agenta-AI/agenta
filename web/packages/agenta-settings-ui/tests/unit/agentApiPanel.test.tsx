// @vitest-environment jsdom
import {cleanup, screen} from "@testing-library/react"
import {afterEach, expect, it, vi} from "vitest"

const {createApiKey} = vi.hoisted(() => ({createApiKey: vi.fn(async () => "NEW_KEY")}))
vi.mock("@agenta/settings", () => ({createApiKey}))

import {AgentApiPanel} from "../../src/publish/AgentApiPanel"

import {click, press, renderView} from "./channelPanelHarness"

afterEach(cleanup)

const render = () =>
    renderView(
        <AgentApiPanel agentId="agent-1" projectId="proj-1" workspaceId="ws-1" host="https://h" />,
    )
const snippet = () => screen.getByTestId("agent-api-snippet").textContent ?? ""
const toggleStreaming = () => click(screen.getByRole("switch"))

it("shows the endpoint and streams by default, against the agent's workflow", async () => {
    await render()
    expect(screen.getByTestId<HTMLInputElement>("agent-api-endpoint").value).toContain(
        "https://h/services/agent/v0/invoke?project_id=proj-1",
    )
    expect(snippet()).toContain("stream=True")
    expect(snippet()).toContain('"Accept": "text/event-stream"')
    expect(snippet()).toMatch(/"workflow": \{\s*"id": "agent-1"/)
})

it("switches to the JSON response and to another language", async () => {
    await render()
    await toggleStreaming()
    expect(snippet()).toContain('"Accept": "application/json"')
    expect(snippet()).not.toContain("text/event-stream")

    await click(screen.getByText("cURL"))
    expect(snippet()).toContain("curl -X POST")
    await toggleStreaming()
    expect(snippet()).toContain("curl -N -X POST")
})

it("fills a created API key into the snippet", async () => {
    await render()
    expect(snippet()).toContain("ApiKey YOUR_API_KEY")
    await press("Create key")
    expect(createApiKey).toHaveBeenCalledWith("ws-1", "proj-1")
    expect(snippet()).toContain("ApiKey NEW_KEY")
})
