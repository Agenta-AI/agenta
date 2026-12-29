/** One question in the question dock: pick one, pick any, Other, fields, failure, access. */
import {act, cleanup, fireEvent, screen, waitFor} from "@testing-library/react"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

import type {ClientToolOutputHandler} from "../../../src/clientTools/ClientToolPart"

import {installStorage, lastOutput, press, renderQuestion, request} from "./questionHelpers"

const ENV = request(
    {
        env: {
            type: "string",
            title: "Environment",
            oneOf: [
                {const: "staging", title: "Staging", description: "Safe to break"},
                {const: "production", title: "Production", description: "Live customers"},
            ],
        },
    },
    ["env"],
)

const accepted = (content: Record<string, unknown>) => ({
    action: "accept",
    content,
    humanFriendlyMessage: "Provided the requested input.",
})

beforeEach(() => {
    installStorage()
})
afterEach(cleanup)

describe("one pick-one question", () => {
    it("shows the question once when the agent's message only repeats it", () => {
        renderQuestion({...ENV, message: "Environment"})

        expect(screen.getAllByText("Environment")).toHaveLength(1)
    })

    it("shows the asker, the rows with their description, and no Send button", () => {
        renderQuestion(ENV)

        expect(screen.getByText("Release Notes Writer")).toBeTruthy()
        expect(screen.getByText("Safe to break")).toBeTruthy()
        expect(screen.queryByRole("button", {name: /Send answer/})).toBeNull()
    })

    it("sends on a click", () => {
        const {settle} = renderQuestion(ENV)

        fireEvent.click(screen.getByText("Production"))

        expect(settle).toHaveBeenCalledTimes(1)
        expect(lastOutput(settle)).toEqual(accepted({env: "production"}))
    })

    it("picks and sends with a digit", () => {
        const {settle} = renderQuestion(ENV)

        press("2")

        expect(lastOutput(settle)).toEqual(accepted({env: "production"}))
    })

    it("numbers only the rows that a digit picks, 1 to 9", () => {
        const many = request(
            {
                env: {
                    type: "string",
                    title: "Region",
                    oneOf: Array.from({length: 11}, (_, i) => ({
                        const: `r${i}`,
                        title: `Region ${i}`,
                    })),
                },
            },
            ["env"],
        )
        renderQuestion(many)
        const chips = screen
            .getAllByRole("radio")
            .map((row) => row.querySelector("span")?.textContent)
        expect(chips.slice(0, 9)).toEqual(["1", "2", "3", "4", "5", "6", "7", "8", "9"])
        expect(chips[9]).toBe("")
    })

    it("selects with the arrows and shows Send answer, so ↵ does not send by accident", () => {
        const {settle} = renderQuestion(ENV)

        press("ArrowDown")
        expect(settle).not.toHaveBeenCalled()
        expect(screen.getByRole("radio", {name: /Production/}).getAttribute("aria-checked")).toBe(
            "true",
        )
        expect(screen.getByRole("button", {name: "Send answer"})).toBeTruthy()
        expect(document.querySelector("[data-key-hint]")).toBeTruthy()

        press("Enter")
        expect(lastOutput(settle)).toEqual(accepted({env: "production"}))
    })

    it("has no footer while idle: Skip is the header ×, and no key hints", () => {
        renderQuestion(ENV)

        expect(screen.queryByRole("button", {name: "Skip"})).toBeNull()
        expect(
            screen.getByRole("button", {name: "Skip this question"}).closest("header"),
        ).toBeTruthy()
        expect(document.querySelector("[data-key-hint]")).toBeNull()
        expect(document.querySelector("[data-dock] footer")).toBeNull()
    })

    it("puts each description under a one-line label, in rows of one height", () => {
        renderQuestion(ENV)

        const description = screen.getByText("Safe to break")
        expect(description.hasAttribute("data-row-description")).toBe(true)
        expect(description.previousElementSibling?.className).toContain("truncate")
        for (const row of screen.getAllByRole("radio"))
            expect(row.className).toContain("min-h-row-double")
    })

    it("selects the row under the cursor on a first ↵ and sends on the second", () => {
        const {settle} = renderQuestion(ENV)

        press("Enter")
        expect(settle).not.toHaveBeenCalled()
        press("Enter")
        expect(lastOutput(settle)).toEqual(accepted({env: "staging"}))
    })

    it("asks for a pick on ⌘↵ with nothing picked", () => {
        const {settle} = renderQuestion(ENV)

        press("Enter", {metaKey: true})

        expect(settle).not.toHaveBeenCalled()
        expect(screen.getByText("Pick one to continue")).toBeTruthy()
    })

    it("skips with the × in the header, and with Esc", () => {
        const first = renderQuestion(ENV)
        fireEvent.click(screen.getByRole("button", {name: "Skip this question"}))
        expect(lastOutput(first.settle)).toMatchObject({action: "decline"})
        cleanup()

        const second = renderQuestion(ENV)
        press("Escape")
        expect(lastOutput(second.settle)).toMatchObject({action: "decline"})
    })

    it("turns a yes-or-no question into two rows, keys 1 and 2", () => {
        const {settle} = renderQuestion(
            request({send: {type: "boolean", title: "Send the email now?"}}, ["send"]),
        )

        expect(screen.getAllByRole("radio").map((row) => row.textContent)).toEqual(["1Yes", "2No"])
        press("2")
        expect(lastOutput(settle)).toEqual(accepted({send: false}))
    })

    it("marks the agent's default as suggested and picked", () => {
        renderQuestion(
            request({
                env: {
                    type: "string",
                    title: "Environment",
                    enum: ["staging", "prod"],
                    default: "prod",
                },
            }),
        )

        const row = screen.getByRole("radio", {name: /prod/})
        expect(row.getAttribute("aria-checked")).toBe("true")
        expect(row.textContent).toContain("Suggested by the agent")
    })
})

describe("Other", () => {
    it("selects the Other row while typing, shows Send answer, and sends the text on ↵", () => {
        const {settle} = renderQuestion(ENV)

        const field = screen.getByRole("textbox", {name: "Other"})
        fireEvent.change(field, {target: {value: "Staging"}})

        // Typed text that matches an option stays text.
        expect(screen.getAllByRole("radio").at(-1)?.getAttribute("aria-checked")).toBe("true")
        expect(screen.getByRole("button", {name: "Send answer"})).toBeTruthy()
        fireEvent.keyDown(field, {key: "Enter"})
        expect(lastOutput(settle)).toEqual(accepted({env: "Staging"}))
    })

    it("unpicks Other and hides Send answer when its text is cleared", () => {
        renderQuestion(ENV)
        const field = screen.getByRole("textbox", {name: "Other"})
        fireEvent.change(field, {target: {value: "abc"}})
        fireEvent.change(field, {target: {value: ""}})

        expect(screen.getAllByRole("radio").at(-1)?.getAttribute("aria-checked")).toBe("false")
        expect(screen.queryByRole("button", {name: "Send answer"})).toBeNull()
    })

    it("leaves an IME's ↵ to the composition", () => {
        const {settle} = renderQuestion(ENV)
        const field = screen.getByRole("textbox", {name: "Other"})
        fireEvent.change(field, {target: {value: "日本"}})

        fireEvent.keyDown(field, {key: "Enter", keyCode: 229})

        expect(settle).not.toHaveBeenCalled()
    })
})

describe("pick any", () => {
    const FILES = request({
        files: {
            type: "array",
            title: "Which files should I delete?",
            items: {type: "string", enum: ["app.js", "app.css", "old.map"]},
        },
    })

    it("shows checkboxes and no numbers, ignores digits, counts the picks and sends them", () => {
        const {settle} = renderQuestion(FILES)

        expect(screen.getAllByRole("checkbox", {hidden: true}).length).toBeGreaterThan(0)
        press("1")
        expect(screen.queryByText("1 picked")).toBeNull()

        fireEvent.click(screen.getByText("app.js"))
        fireEvent.click(screen.getByText("old.map"))
        expect(screen.getByText("2 picked")).toBeTruthy()
        expect(settle).not.toHaveBeenCalled()

        fireEvent.click(screen.getByRole("button", {name: "Send answer"}))
        expect(lastOutput(settle)).toEqual(accepted({files: ["app.js", "old.map"]}))
    })

    it("draws the box with the strong border and a primary fill when checked", () => {
        renderQuestion(FILES)
        fireEvent.click(screen.getByText("app.js"))

        const box = document.querySelector<HTMLElement>("[data-slot=checkbox]")
        expect(box?.className).toContain("border-border-strong")
        expect(box?.className).toContain("enabled:data-[state=checked]:bg-primary")
        expect(box?.className).not.toContain("enabled:data-[state=checked]:bg-foreground")
    })

    it("adds an Other entry next to the picks instead of replacing them", () => {
        const {settle} = renderQuestion(FILES)

        fireEvent.click(screen.getByText("app.js"))
        fireEvent.change(screen.getByRole("textbox", {name: "Other"}), {
            target: {value: "dist/"},
        })
        fireEvent.click(screen.getByRole("button", {name: "Send answer"}))

        expect(lastOutput(settle)).toEqual(accepted({files: ["app.js", "dist/"]}))
    })
})

describe("fields", () => {
    it("sends text on ↵ and from the dock on ⌘↵", () => {
        const text = request({subject: {type: "string", title: "Email subject"}}, ["subject"])
        const first = renderQuestion(text)
        const field = screen.getByRole("textbox", {name: "Email subject"})
        fireEvent.change(field, {target: {value: "Hello"}})
        fireEvent.keyDown(field, {key: "Enter"})
        expect(lastOutput(first.settle)).toEqual(accepted({subject: "Hello"}))
        cleanup()

        const second = renderQuestion(text)
        fireEvent.change(screen.getByRole("textbox", {name: "Email subject"}), {
            target: {value: "Hi"},
        })
        press("Enter", {metaKey: true})
        expect(lastOutput(second.settle)).toEqual(accepted({subject: "Hi"}))
    })

    it("leaves a field on Esc and keeps focus in the dock", () => {
        const {settle} = renderQuestion(
            request({subject: {type: "string", title: "Subject"}}, ["subject"]),
        )
        const field = screen.getByRole("textbox", {name: "Subject"})
        field.focus()
        fireEvent.keyDown(field, {key: "Escape"})

        expect(document.activeElement?.hasAttribute("data-dock-heading")).toBe(true)
        expect(settle).not.toHaveBeenCalled()
    })

    it("keeps ↵ as a new line in long text and sends on ⌘↵", () => {
        const {settle} = renderQuestion(
            request({note: {type: "string", title: "Note", format: "multiline"}}),
        )
        const field = screen.getByRole("textbox", {name: "Note"})
        fireEvent.change(field, {target: {value: "line one"}})

        fireEvent.keyDown(field, {key: "Enter"})
        expect(settle).not.toHaveBeenCalled()
        fireEvent.keyDown(field, {key: "Enter", metaKey: true})
        expect(lastOutput(settle)).toEqual(accepted({note: "line one"}))
    })

    it("checks a number on ↵ and shows the problem under the field", () => {
        const {settle} = renderQuestion(
            request({n: {type: "integer", title: "How many reminders?", minimum: 1, maximum: 5}}),
        )
        expect(screen.getByText(/1–5/)).toBeTruthy()
        const field = screen.getByRole("spinbutton", {name: "How many reminders?"})

        fireEvent.change(field, {target: {value: "9"}})
        fireEvent.keyDown(field, {key: "Enter"})

        expect(settle).not.toHaveBeenCalled()
        expect(screen.getByText("Must be 5 or less")).toBeTruthy()
        expect(field.getAttribute("aria-invalid")).toBe("true")
    })

    it("collects a list as chips and warns on a duplicate", () => {
        const {settle} = renderQuestion(
            request({to: {type: "array", title: "Recipients", items: {type: "string"}}}),
        )
        const field = screen.getByRole("textbox", {name: "Recipients"})

        fireEvent.change(field, {target: {value: "dana"}})
        fireEvent.keyDown(field, {key: "Enter"})
        fireEvent.change(field, {target: {value: "dana"}})
        fireEvent.keyDown(field, {key: "Enter"})
        expect(screen.getByText("dana is already in the list")).toBeTruthy()

        press("Enter", {metaKey: true})
        expect(lastOutput(settle)).toEqual(accepted({to: ["dana"]}))
    })

    it("gives a date a picker, not a field to type an ISO string into", () => {
        renderQuestion(request({due: {type: "string", title: "Due date", format: "date"}}))

        expect(screen.getByText("Pick a date")).toBeTruthy()
        expect(screen.queryByRole("textbox", {name: "Due date"})).toBeNull()
    })
})

describe("a failed answer", () => {
    it("comes back with the typed value, the banner and Try again (Q-106)", async () => {
        const settle = vi.fn<ClientToolOutputHandler>(() => false)
        renderQuestion(request({subject: {type: "string", title: "Email subject"}}, ["subject"]), {
            settle,
        })
        fireEvent.change(screen.getByRole("textbox", {name: "Email subject"}), {
            target: {value: "Quarterly report"},
        })

        await act(async () => {
            fireEvent.click(screen.getByRole("button", {name: "Send answer"}))
        })

        await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("did not send"))
        expect(
            (screen.getByRole("textbox", {name: "Email subject"}) as HTMLInputElement).value,
        ).toBe("Quarterly report")
        settle.mockImplementation(() => true)
        await act(async () => {
            fireEvent.click(screen.getByRole("button", {name: "Try again"}))
        })
        expect(lastOutput(settle)).toEqual(accepted({subject: "Quarterly report"}))
    })

    it("keeps the picked row selected after a failed pick", async () => {
        const settle = vi.fn<ClientToolOutputHandler>(() => Promise.reject(new Error("offline")))
        renderQuestion(ENV, {settle})

        await act(async () => {
            fireEvent.click(screen.getByText("Production"))
        })

        await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy())
        expect(screen.getByRole("radio", {name: /Production/}).getAttribute("aria-checked")).toBe(
            "true",
        )
    })
})

describe("when it cannot be answered", () => {
    it("says it was answered elsewhere and offers no buttons", () => {
        renderQuestion(ENV, {meta: {settled: true}})

        expect(screen.getByText("This question was answered in another window.")).toBeTruthy()
        expect(screen.queryByRole("button", {name: "Skip this question"})).toBeNull()
        // The footer line already says it: no tag repeats it in the header.
        expect(document.querySelector('[data-slot="badge"]')).toBeNull()
    })

    it("shows the lock line and takes no keys when read-only", () => {
        const {settle} = renderQuestion(ENV, {
            access: {kind: "read-only", line: "Only Maya can answer"},
        })

        expect(screen.getByText("Only Maya can answer")).toBeTruthy()
        press("1")
        fireEvent.click(screen.getByText("Production"))
        expect(settle).not.toHaveBeenCalled()
    })

    it("turns the buttons off while it checks who can answer", () => {
        renderQuestion(request({subject: {type: "string", title: "Email subject"}}), {
            access: {kind: "checking"},
        })

        expect(screen.getByText("Checking who can answer")).toBeTruthy()
        expect(
            (screen.getByRole("button", {name: "Send answer"}) as HTMLButtonElement).disabled,
        ).toBe(true)
    })
})
