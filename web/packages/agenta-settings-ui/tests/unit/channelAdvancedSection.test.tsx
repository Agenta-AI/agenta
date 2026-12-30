import {cleanup, screen, waitFor, within} from "@testing-library/react"
import {afterEach, expect, it, vi} from "vitest"

import {
    ChannelAdvancedSection,
    type ChannelAnswersInProps,
} from "../../src/channels/ChannelAdvancedSection"
import {NOOP_ACTIONS} from "../../src/channels/helpers"
import type {ChannelsActions} from "../../src/channels/types"

import {choose, click, renderView} from "./channelPanelHarness"

afterEach(cleanup)

const open = (overrides: Partial<ChannelsActions>, answersIn?: ChannelAnswersInProps) =>
    renderView(
        <ChannelAdvancedSection
            platform="slack"
            connectionId="connection"
            actions={{...NOOP_ACTIONS, ...overrides}}
            answersIn={answersIn}
        />,
    )

const READ = "channels-advanced-read"
const ANSWERS = "channels-advanced-answers"
const group = (id: string) => screen.getByTestId(id)
const box = (id: string, name: string) =>
    within(group(id)).getByRole<HTMLInputElement>("checkbox", {name: new RegExp(name)})
const isChecked = (element: HTMLElement) => element.getAttribute("aria-checked") === "true"
const picked = (id: string) =>
    within(group(id)).getAllByRole("radio").findIndex(isChecked) === 0 ? "all" : "only"

const CHANNELS = [
    {key: "k1", name: "#support", kind: "topic" as const},
    {key: "k2", name: "#releases", kind: "topic" as const},
    {key: "k3", name: "#finance", kind: "topic" as const},
]

it("saves only the checked channels under Only these channels", async () => {
    const writeToolSettings = vi.fn(async () => {})
    await open({writeToolSettings, listReadableChannels: async () => CHANNELS})
    await choose(/^Only these/, group(READ))
    expect(writeToolSettings).not.toHaveBeenCalled()
    await click(box(READ, "#support"))
    await click(box(READ, "#releases"))
    await click(screen.getByTestId(`${READ}-save`))
    expect(writeToolSettings).toHaveBeenCalledWith("connection", {
        canPostOutsideConversation: true,
        readableSpaceKeys: ["k1", "k2"],
    })
})

it("shows the error and the stored value after a failed save", async () => {
    const stored = {canPostOutsideConversation: true, readableSpaceKeys: ["k1"]}
    const readToolSettings = vi.fn(async () => stored)
    await open({
        readToolSettings,
        listReadableChannels: async () => CHANNELS,
        writeToolSettings: vi.fn().mockRejectedValue(new Error("The backend refused it")),
    })
    expect(picked(READ)).toBe("only")
    await choose(/^All/, group(READ))
    expect(await screen.findByRole("button", {name: "Retry"})).toBeTruthy()
    expect(picked(READ)).toBe("only")
    expect(isChecked(box(READ, "#support"))).toBe(true)
    expect(isChecked(box(READ, "#releases"))).toBe(false)
    expect(readToolSettings).toHaveBeenCalledTimes(2)
})

it("keeps an unsaved channel checklist when the posting switch is saved", async () => {
    const writeToolSettings = vi.fn(async () => {})
    await open({writeToolSettings, listReadableChannels: async () => CHANNELS})
    await choose(/^Only these/, group(READ))
    await click(box(READ, "#support"))
    await click(screen.getByTestId("channels-advanced-post"))
    expect(writeToolSettings).toHaveBeenCalledWith("connection", {
        canPostOutsideConversation: false,
        readableSpaceKeys: null,
    })
    expect(picked(READ)).toBe("only")
    expect(isChecked(box(READ, "#support"))).toBe(true)
})

const PLACES = [
    {id: "s1", kind: "topic" as const, name: "#support"},
    {id: "s2", kind: "topic" as const, name: "#random"},
]

const openAnswersIn = (
    behavior: ChannelAnswersInProps["behavior"],
    onSave: ChannelAnswersInProps["onSave"],
    busy = false,
) => open({}, {behavior, channels: PLACES, onSave, busy})

it("limits the channels it answers in to the checked ones", async () => {
    const onSave = vi.fn(async () => {})
    await openAnswersIn({dm: true, group: true, spaceIds: null}, onSave)
    expect(picked(ANSWERS)).toBe("all")
    await choose(/^Only these/, group(ANSWERS))
    await click(box(ANSWERS, "#support"))
    await click(screen.getByTestId(`${ANSWERS}-save`))
    expect(onSave).toHaveBeenCalledWith(["s1"])
})

it("saves Only these channels with nothing checked", async () => {
    const onSave = vi.fn(async () => {})
    await openAnswersIn({dm: true, group: true, spaceIds: null}, onSave)
    await choose(/^Only these/, group(ANSWERS))
    await click(screen.getByTestId(`${ANSWERS}-save`))
    expect(onSave).toHaveBeenCalledWith([])
})

it("reads chosen channels back as chosen and goes back to all", async () => {
    const onSave = vi.fn(async () => {})
    await openAnswersIn({dm: true, group: true, spaceIds: ["s2"]}, onSave)
    expect(picked(ANSWERS)).toBe("only")
    expect(isChecked(box(ANSWERS, "#random"))).toBe(true)
    expect(isChecked(box(ANSWERS, "#support"))).toBe(false)
    await choose(/^All/, group(ANSWERS))
    expect(onSave).toHaveBeenCalledWith(null)
})

it("offers no choice of channels while the Channels switch is off", async () => {
    await openAnswersIn({dm: true, group: false, spaceIds: null}, vi.fn())
    expect(screen.queryByTestId(ANSWERS)).toBeNull()
    expect(screen.getByRole("region", {name: "Channels it answers in"}).textContent).toContain(
        "switched off",
    )
})

it("shows the stored channels again when a save fails", async () => {
    const onSave = vi.fn(async () => {
        throw new Error("Could not save this setting.")
    })
    await openAnswersIn({dm: true, group: true, spaceIds: ["s2"]}, onSave)
    await choose(/^All/, group(ANSWERS))
    expect(await screen.findByRole("button", {name: "Retry"})).toBeTruthy()
    await waitFor(() => expect(picked(ANSWERS)).toBe("only"))
    expect(isChecked(box(ANSWERS, "#random"))).toBe(true)
})

it("keeps the checklist off while a switch saves", async () => {
    const onSave = vi.fn(async () => {})
    await openAnswersIn({dm: true, group: true, spaceIds: ["s1"]}, onSave, true)
    expect(screen.getByTestId<HTMLButtonElement>(`${ANSWERS}-save`).disabled).toBe(true)
    await click(box(ANSWERS, "#random"))
    expect(isChecked(box(ANSWERS, "#random"))).toBe(false)
    await choose(/^All/, group(ANSWERS))
    expect(onSave).not.toHaveBeenCalled()
})
