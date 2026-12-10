// @vitest-environment jsdom
import {createRef, useState} from "react"

import {act, cleanup, fireEvent, render, screen} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import {
    ComposerModelMenu,
    type ComposerModel,
} from "../../../../src/components/composer/ComposerModelMenu"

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
        {
            key: "openai",
            label: "OpenAI",
            iconKey: "openai",
            options: [{value: "gpt-5.5", label: "GPT-5.5"}],
        },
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
    await act(async () =>
        fireEvent.click(screen.getByRole("button", {name: /^Model: Sonnet 5\.5/})),
    )
}

describe("the model menu", () => {
    it("names the current model on its button", () => {
        stubWindow()
        render(<Host model={modelWith()} />)
        expect(
            screen.getByRole("button", {name: "Model: Sonnet 5.5. Change the model"}),
        ).toBeTruthy()
    })

    it("groups models by provider and starts on the current one", async () => {
        await openMenu(modelWith())
        expect(screen.getByText("Anthropic")).toBeTruthy()
        expect(screen.getByText("OpenAI")).toBeTruthy()
        const active = screen
            .getAllByRole("option")
            .find((o) => o.getAttribute("aria-selected") === "true")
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

    it("shows a model with no tagline as one 32px line with a bare logo", async () => {
        await openMenu(modelWith())
        const opus = screen.getAllByRole("option").find((o) => o.textContent?.includes("Opus 5.5"))
        expect(opus?.querySelector(".text-meta")).toBeNull()
        expect(opus?.className).toContain("min-h-8")
        expect(opus?.querySelector(".bg-secondary")).toBeNull()
    })

    it("labels groups only when there are two or more providers", async () => {
        const one = modelWith()
        one.groups = [one.groups[0]]
        await openMenu(one)
        expect(screen.queryByText("Anthropic")).toBeNull()
    })

    it("has no search box: typing on the list filters it, says so, and Enter picks", async () => {
        const model = modelWith()
        await openMenu(model)
        expect(screen.queryByRole("combobox")).toBeNull()
        const list = screen.getByRole("listbox")
        for (const key of ["g", "p", "t"]) await act(async () => fireEvent.keyDown(list, {key}))
        expect(screen.getByText("gpt").tagName).toBe("B")
        expect(screen.getByText("clear")).toBeTruthy()
        expect(screen.getAllByRole("option")).toHaveLength(1)
        // One group left: no group label.
        expect(screen.queryByText("OpenAI")).toBeNull()
        await act(async () => fireEvent.keyDown(list, {key: "Enter"}))
        expect(model.onPick).toHaveBeenCalledWith(
            "gpt-5.5",
            expect.objectContaining({label: "GPT-5.5"}),
        )
        expect(screen.queryByRole("listbox")).toBeNull()
    })

    it("clears the filter line with Backspace", async () => {
        await openMenu(modelWith())
        const list = screen.getByRole("listbox")
        await act(async () => fireEvent.keyDown(list, {key: "z"}))
        expect(screen.getByText("No model matches “z”")).toBeTruthy()
        await act(async () => fireEvent.keyDown(list, {key: "Backspace"}))
        expect(screen.queryByText(/Filtering:/)).toBeNull()
        expect(screen.getAllByRole("option")).toHaveLength(3)
    })

    it("wraps the arrow keys", async () => {
        await openMenu(modelWith())
        const list = screen.getByRole("listbox")
        const active = () =>
            screen.getAllByRole("option").find((o) => o.getAttribute("aria-selected") === "true")
                ?.textContent
        await act(async () => fireEvent.keyDown(list, {key: "ArrowUp"}))
        expect(active()).toContain("GPT-5.5")
        await act(async () => fireEvent.keyDown(list, {key: "ArrowDown"}))
        expect(active()).toContain("Sonnet 5.5")
        await act(async () => fireEvent.keyDown(list, {key: "End"}))
        expect(active()).toContain("GPT-5.5")
    })

    it("moves the highlight with the pointer and returns it to the chosen model on leaving", async () => {
        await openMenu(modelWith())
        const list = screen.getByRole("listbox")
        const active = () =>
            screen.getAllByRole("option").find((o) => o.getAttribute("aria-selected") === "true")
                ?.textContent
        await act(async () => fireEvent.mouseMove(screen.getByRole("option", {name: /GPT-5\.5/})))
        expect(active()).toContain("GPT-5.5")
        await act(async () => fireEvent.pointerLeave(list))
        expect(active()).toContain("Sonnet 5.5")
    })

    it("keeps Add a model provider out of the options", async () => {
        await openMenu(modelWith())
        expect(
            screen
                .getAllByRole("option")
                .some((o) => o.textContent?.includes("Add a model provider")),
        ).toBe(false)
    })

    it("closes and opens provider setup from its last row", async () => {
        const model = modelWith()
        await openMenu(model)
        await act(async () =>
            fireEvent.click(screen.getByRole("button", {name: "Add a model provider"})),
        )
        expect(model.onAddProvider).toHaveBeenCalledTimes(1)
        expect(screen.queryByRole("listbox")).toBeNull()
    })
})

describe("the model menu's filter and Esc", () => {
    it("clears the filter on the first Esc and closes on the second", async () => {
        await openMenu(modelWith())
        const list = screen.getByRole("listbox")
        await act(async () => fireEvent.keyDown(list, {key: "g"}))
        expect(screen.getAllByRole("option")).toHaveLength(1)
        await act(async () => fireEvent.keyDown(list, {key: "Escape"}))
        expect(screen.getByRole("listbox")).toBeTruthy()
        expect(screen.getAllByRole("option")).toHaveLength(3)
        await act(async () => fireEvent.keyDown(screen.getByRole("listbox"), {key: "Escape"}))
        expect(screen.queryByRole("listbox")).toBeNull()
    })
})

describe("the model menu with no match", () => {
    it("shows no filter line, only the no-match row", async () => {
        await openMenu(modelWith())
        const list = screen.getByRole("listbox")
        for (const key of ["z", "z", "q"]) await act(async () => fireEvent.keyDown(list, {key}))
        expect(screen.getByText("No model matches “zzq”")).toBeTruthy()
        expect(screen.queryByText("clear")).toBeNull()
    })
})
