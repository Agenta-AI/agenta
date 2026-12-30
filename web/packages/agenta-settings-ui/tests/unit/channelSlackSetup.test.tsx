// @vitest-environment jsdom
import {cleanup, screen} from "@testing-library/react"
import {afterEach, expect, it, vi} from "vitest"

import {ChannelManagePanel} from "../../src/channels/ChannelManagePanel"
import {NOOP_ACTIONS, fieldPatternError} from "../../src/channels/helpers"
import type {
    ChannelConnection,
    ChannelSpaceCandidate,
    ChannelsActions,
} from "../../src/channels/types"

import {click, press, renderView, rowsOf} from "./channelPanelHarness"

const CANDIDATES: ChannelSpaceCandidate[] = [
    {
        kind: "topic",
        externalLocator: {channel: "C1"},
        displayName: "general",
        isConfigured: false,
        membership: "member",
    },
    {
        kind: "topic",
        externalLocator: {channel: "C2"},
        displayName: "random",
        isConfigured: false,
        membership: "joinable",
    },
    {
        kind: "topic",
        externalLocator: {channel: "C3"},
        displayName: "leadership",
        isConfigured: false,
        membership: "invite_required",
    },
]

afterEach(cleanup)

const openPicker = async (overrides: Partial<ChannelsActions>, handle?: string | null) => {
    const connection: ChannelConnection = {
        platform: "slack",
        kind: "custom",
        status: "connected",
        connectionId: "connection",
        agent: {id: "agent", name: "QA"},
        dm: "allow",
        group: "allow",
        chats: [],
        handle,
    }
    await renderView(
        <ChannelManagePanel
            agentName="QA"
            agentId="agent"
            connection={connection}
            onConnectHere={async () => {}}
            onDisconnect={async () => {}}
            actions={{
                ...NOOP_ACTIONS,
                discoverSpaces: async () => CANDIDATES,
                ...overrides,
            }}
        />,
    )
    await press("Add channel")
}

const candidateBox = (name: string) => screen.getByRole("checkbox", {name: new RegExp(name)})
const save = () => screen.getByTestId<HTMLButtonElement>("channels-space-add")

it("asks for an /invite by the bot's handle instead of adding a private channel", async () => {
    const addSpace = vi.fn(async () => {})
    await openPicker({addSpace}, "@support-bot")
    await click(candidateBox("leadership"))
    expect(candidateBox("leadership").getAttribute("aria-checked")).toBe("false")
    expect(save().disabled).toBe(true)
    expect(document.body.textContent).toContain("/invite @support-bot")
    expect(addSpace).not.toHaveBeenCalled()
})

it("falls back to @Agenta when Slack reported no handle", async () => {
    await openPicker({}, null)
    expect(document.body.textContent).toContain("/invite @Agenta")
})

it("marks the channels the app is already in", async () => {
    await openPicker({}, "@support-bot")
    const [general, random] = rowsOf("Slack channels")
    expect(general).toContain("In channel")
    expect(random).not.toContain("In channel")
})

it("adds a public channel and says so when the bot cannot join it", async () => {
    const addSpace = vi.fn(async () => {
        throw new Error("The Slack app lacks the channels:join permission.")
    })
    await openPicker({addSpace}, "@support-bot")
    await click(candidateBox("random"))
    await click(save())
    expect(addSpace).toHaveBeenCalledWith("connection", CANDIDATES[1])
    expect(document.body.textContent).toContain("Not added")
})

it("flags a Client ID in the App ID field with the declared error", () => {
    const field = {
        name: "api_app_id",
        label: "App ID",
        secret: false,
        required: true,
        pattern: "^A[A-Z0-9]+$",
        patternError: "This is not an App ID.",
    }
    expect(fieldPatternError(field, "7970714728294.12134175385185")).toBe("This is not an App ID.")
    expect(fieldPatternError(field, " A0B12CD34EF ")).toBeNull()
    expect(fieldPatternError(field, "")).toBeNull()
    expect(fieldPatternError({...field, pattern: "("}, "anything")).toBeNull()
})
