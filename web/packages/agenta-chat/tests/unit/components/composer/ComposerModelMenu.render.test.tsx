// @vitest-environment jsdom
import {createRef, useState} from "react"

import {act, cleanup, fireEvent, render, screen} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import {ComposerModelMenu, type ComposerModel} from "../../../../src/components/composer/ComposerModelMenu"

import {stubWindow} from "./media"

afterEach(cleanup)

const modelWith = (): ComposerModel => ({
    groups: [
        {
            key: "anthropic",
            label: "Anthropic",
            iconKey: "anthropic",
            options: [
                {value: "claude-sonnet-5-5", label: "Sonnet 5.5"},
                {value: "claude-opus-5-5", label: "Opus 5.5"},
            ],
        },
        {key: "openai", label: "OpenAI", iconKey: "openai", options: [{value: "gpt-5.5", label: "GPT-5.5"}]},
    ],
    value: "claude-sonnet-5-5",
    onPick: vi.fn(),
    onAddProvider: vi.fn(),
})

const Host = ({model, compact = false}: {model: ComposerModel; compact?: boolean}) => {
    const [open, setOpen] = useState(false)
    return (
        <ComposerModelMenu
            model={model}
            open={open}
            onOpenChange={setOpen}
            anchorRef={createRef()}
            compact={compact}
            touch={compact}
        />
    )
}

const openMenu = async (model: ComposerModel, compact = false) => {
    stubWindow({touch: compact, compact})
    render(<Host model={model} compact={compact} />)
    await act(async () => fireEvent.click(screen.getByRole("button", {name: /^Model: Sonnet 5\.5/})))
}

describe("the model menu", () => {
    it("names the current model on its button", () => {
        stubWindow()
        render(<Host model={modelWith()} />)
        expect(screen.getByRole("button", {name: "Model: Sonnet 5.5. Change the model"})).toBeTruthy()
    })

    it("groups models by provider and starts on the current one", async () => {
        await openMenu(modelWith())
        expect(screen.getByText("Anthropic")).toBeTruthy()
        expect(screen.getByText("OpenAI")).toBeTruthy()
        const active = screen.getAllByRole("option").find((o) => o.getAttribute("aria-selected") === "true")
        expect(active?.textContent).toContain("Sonnet 5.5")
    })

    it("shows the catalog's tagline under the name, with the full text on hover", async () => {
        const model = modelWith()
        model.groups[0].options[1] = {
            ...model.groups[0].options[1],
            tagline: "Strong reasoning, mid price",
            description: "Strong reasoning for long agentic work.",
            searchCaption: "Anthropic",
        }
        await openMenu(model)
        const opus = screen.getAllByRole("option").find((o) => o.textContent?.includes("Opus 5.5"))
        const line = opus?.querySelector(".truncate.text-meta")
        expect(line?.textContent).toBe("Strong reasoning, mid price")
        expect(line?.getAttribute("title")).toBe("Strong reasoning for long agentic work.")
    })

    it("falls back to the full description when there is no tagline", async () => {
        const model = modelWith()
        model.groups[0].options[1] = {
            ...model.groups[0].options[1],
            description: "Strong reasoning for long agentic work.",
        }
        await openMenu(model)
        const opus = screen.getAllByRole("option").find((o) => o.textContent?.includes("Opus 5.5"))
        expect(opus?.textContent).toContain("Strong reasoning for long agentic work.")
    })

    it("filters from the search and picks with Enter", async () => {
        const model = modelWith()
        await openMenu(model)
        const search = screen.getByRole("combobox")
        await act(async () => fireEvent.change(search, {target: {value: "gpt"}}))
        expect(screen.getAllByRole("option")).toHaveLength(1)
        await act(async () => fireEvent.keyDown(search, {key: "Enter"}))
        expect(model.onPick).toHaveBeenCalledWith("gpt-5.5", expect.objectContaining({label: "GPT-5.5"}))
        expect(screen.queryByRole("listbox")).toBeNull()
    })

    it("says so when no model matches", async () => {
        await openMenu(modelWith())
        await act(async () =>
            fireEvent.change(screen.getByRole("combobox"), {target: {value: "zzz"}}),
        )
        expect(screen.getByText("No model matches “zzz”")).toBeTruthy()
    })

    it("wraps the arrow keys", async () => {
        await openMenu(modelWith())
        const search = screen.getByRole("combobox")
        const active = () =>
            screen.getAllByRole("option").find((o) => o.getAttribute("aria-selected") === "true")?.textContent
        await act(async () => fireEvent.keyDown(search, {key: "ArrowUp"}))
        expect(active()).toContain("GPT-5.5")
        await act(async () => fireEvent.keyDown(search, {key: "ArrowDown"}))
        expect(active()).toContain("Sonnet 5.5")
        await act(async () => fireEvent.keyDown(search, {key: "End"}))
        expect(active()).toContain("GPT-5.5")
    })

    it("closes and opens provider setup from its last row", async () => {
        const model = modelWith()
        await openMenu(model)
        await act(async () => fireEvent.click(screen.getByRole("button", {name: "Add a model provider"})))
        expect(model.onAddProvider).toHaveBeenCalledTimes(1)
        expect(screen.queryByRole("listbox")).toBeNull()
    })
})
