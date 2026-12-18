/** Several questions in the question dock: one at a time with a review, and all at once. */
import {cleanup, fireEvent, screen} from "@testing-library/react"
import {afterEach, beforeEach, describe, expect, it} from "vitest"

import {
    CHOICE_FORM_INPUT,
    CHOICE_FORM_NOTES,
} from "../../../../../storybook/fixtures/builderLayout/choice-form"
import {ELICITATION_LAYOUT_KEY} from "../../../src/hooks/useElicitationLayout"

import {installStorage, lastOutput, press, renderQuestion, request} from "./questionHelpers"

const INVITE = request(
    {
        length: {type: "string", title: "Meeting length", enum: ["15 min", "30 min", "60 min"]},
        who: {type: "string", title: "Who should attend?"},
        note: {type: "string", title: "Note for the invite", format: "multiline"},
    },
    ["length", "who"],
    {"x-ag-order": ["length", "who", "note"]},
)
const STEPPED = {...INVITE, requestedSchema: {...INVITE.requestedSchema, "x-ag-stepper": true}}
const MULTI_STEPPED = request(
    {
        channels: {
            type: "array",
            title: "Which channels?",
            description: "Pick any",
            items: {type: "string", enum: ["#support", "#billing"]},
        },
        who: {type: "string", title: "Who should attend?"},
    },
    [],
    {"x-ag-order": ["channels", "who"], "x-ag-stepper": true},
)

let storage: Storage
beforeEach(() => {
    storage = installStorage()
})
afterEach(cleanup)

const badge = () => screen.getByText(/^\d of \d$|^Review$/)

describe("one at a time", () => {
    it("moves on at once when a choice is clicked, with the Next motion and no hold", () => {
        renderQuestion(STEPPED)
        expect(badge().textContent).toBe("1 of 3")

        fireEvent.click(screen.getByText("30 min"))

        expect(badge().textContent).toBe("2 of 3")
        expect(screen.getByRole("textbox", {name: "Who should attend?"})).toBeTruthy()
        expect(document.querySelector(".ag-dock-next")).toBeTruthy()
        expect(screen.queryByText(/Picked/)).toBeNull()
    })

    it("picks with a digit and moves on; ‹ returns with the pick kept", () => {
        renderQuestion(STEPPED)

        press("3")
        expect(badge().textContent).toBe("2 of 3")

        fireEvent.click(screen.getByRole("button", {name: "Previous question"}))
        expect(badge().textContent).toBe("1 of 3")
        expect(document.querySelector(".ag-dock-back")).toBeTruthy()
        expect(screen.getByRole("radio", {name: /60 min/}).getAttribute("aria-checked")).toBe(
            "true",
        )
    })

    it("rests the highlight on the picked row when you come back to a question", () => {
        renderQuestion(STEPPED)

        press("3")
        fireEvent.click(screen.getByRole("button", {name: "Previous question"}))

        const row = (name: RegExp) => screen.getByRole("radio", {name})
        expect(row(/60 min/).hasAttribute("data-glide-active")).toBe(true)
        fireEvent.pointerEnter(row(/15 min/))
        fireEvent.pointerLeave(row(/15 min/).closest("[data-option-list]")!)
        expect(row(/60 min/).hasAttribute("data-glide-active")).toBe(true)
        expect(row(/15 min/).hasAttribute("data-glide-active")).toBe(false)
    })

    it("keeps › off on a new question and on after going back", () => {
        renderQuestion(STEPPED)
        const pagerNext = () => screen.getByRole("button", {name: "Go to the next question"})

        expect(pagerNext().getAttribute("aria-disabled")).toBe("true")
        fireEvent.click(pagerNext())
        expect(badge().textContent).toBe("1 of 3")

        fireEvent.click(screen.getByText("30 min"))
        expect(pagerNext().getAttribute("aria-disabled")).toBe("true")
        fireEvent.click(screen.getByRole("button", {name: "Previous question"}))
        expect(badge().textContent).toBe("1 of 3")
        expect(screen.getByRole("radio", {name: /30 min/}).getAttribute("aria-checked")).toBe(
            "true",
        )

        expect(pagerNext().getAttribute("aria-disabled")).toBe("false")
        fireEvent.click(pagerNext())
        expect(badge().textContent).toBe("2 of 3")
        expect(document.querySelector(".ag-dock-next")).toBeTruthy()
        expect(screen.getByRole("button", {name: "Next question"})).toBeTruthy()
    })

    it("shows the question with no number and its hint on its own line", () => {
        renderQuestion(MULTI_STEPPED)

        const label = document.querySelector("[data-question-label]")
        expect(label?.children[0]?.textContent).toBe("Which channels?")
        expect(label?.children[1]?.textContent).toBe("Pick any")
    })

    it("keeps the footer to the pager, with no picked count", () => {
        renderQuestion(MULTI_STEPPED)
        fireEvent.click(screen.getByText("#support"))

        expect(screen.getByRole("checkbox", {name: "#support"}).getAttribute("aria-checked")).toBe(
            "true",
        )
        expect(screen.queryByText("1 picked")).toBeNull()
    })

    it("counts in the footer pager, not in the header", () => {
        renderQuestion(STEPPED)
        expect(screen.queryByText(/^Question \d of \d$/)).toBeNull()
        expect(screen.getByRole("group", {name: "Questions"})).toBeTruthy()
    })

    it("says a required choice is empty next to the buttons, focuses the first option, and clears on a pick", () => {
        const CHANNELS = request(
            {
                channels: {
                    type: "array",
                    title: "Which channels?",
                    items: {type: "string", enum: ["#support", "#billing"]},
                },
                note: {type: "string", title: "Note"},
            },
            ["channels"],
            {"x-ag-order": ["channels", "note"], "x-ag-stepper": true},
        )
        renderQuestion(CHANNELS)
        expect(screen.getByText("Pick one or more")).toBeTruthy()

        fireEvent.click(screen.getByRole("button", {name: "Next question"}))

        const alert = screen.getByRole("alert")
        expect(alert.textContent).toBe("Pick at least one")
        expect(alert.closest("footer")).toBeTruthy()
        expect(document.activeElement?.hasAttribute("data-option-list")).toBe(true)
        expect(badge().textContent).toBe("1 of 2")

        fireEvent.click(screen.getByText("#billing"))
        expect(screen.queryByRole("alert")).toBeNull()
    })

    it("shows the problem under the field instead of moving on", () => {
        renderQuestion(STEPPED)
        press("1")

        fireEvent.click(screen.getByRole("button", {name: "Next question"}))

        expect(badge().textContent).toBe("2 of 3")
        expect(screen.getByText("This one is required")).toBeTruthy()
    })

    it("starts the next question at the top of the body, not where the last one was scrolled", () => {
        renderQuestion(STEPPED)
        const body = document.querySelector<HTMLElement>("[data-dock-body]")!
        body.scrollTop = 120
        press("2")
        expect(body.scrollTop).toBe(0)
    })

    it("walks to the review with Skip and ⌘→, then sends the answers", () => {
        const {settle} = renderQuestion(STEPPED)
        press("2")
        fireEvent.change(screen.getByRole("textbox", {name: "Who should attend?"}), {
            target: {value: "Dana"},
        })
        fireEvent.click(screen.getByRole("button", {name: "Next question"}))
        expect(screen.getByRole("button", {name: "Review answers"})).toBeTruthy()
        fireEvent.click(screen.getByRole("button", {name: "Skip"}))

        expect(screen.queryByText(/^Review$/)).toBeNull()
        // The counts sit in the header meta; the body has no extra summary line.
        expect(screen.getByText("2 answered, 1 skipped").closest("header")).toBeTruthy()
        expect(screen.queryByText(/Review your answers/)).toBeNull()
        const note = screen.getByRole("button", {name: "Change the answer to Note for the invite"})
        expect(note.textContent).toContain("Skipped")

        press("Enter", {metaKey: true})
        expect(lastOutput(settle)).toMatchObject({
            action: "accept",
            content: {length: "30 min", who: "Dana"},
        })
    })

    it("glides one highlight between the review rows, and drops it when the pointer leaves", () => {
        renderQuestion(STEPPED)
        press("1")
        fireEvent.click(screen.getByRole("button", {name: "Skip"}))
        fireEvent.click(screen.getByRole("button", {name: "Skip"}))

        const list = document.querySelector("[data-review-list]")!
        const active = () => [...list.querySelectorAll("[data-glide-active]")]
        const row = (name: string) => screen.getByRole("button", {name})
        expect(list.querySelector("[data-slot=menu-glide]")).toBeTruthy()

        fireEvent.pointerOver(row("Change the answer to Meeting length"))
        expect(active()).toEqual([row("Change the answer to Meeting length")])
        fireEvent.pointerOver(row("Change the answer to Who should attend?"))
        expect(active()).toEqual([row("Change the answer to Who should attend?")])

        fireEvent.blur(document.activeElement!)
        fireEvent.pointerLeave(list)
        expect(active()).toEqual([])
    })

    it("goes back to a question from its review row", () => {
        renderQuestion(STEPPED)
        press("1")
        fireEvent.change(screen.getByRole("textbox", {name: "Who should attend?"}), {
            target: {value: "Omar"},
        })
        fireEvent.click(screen.getByRole("button", {name: "Next question"}))
        fireEvent.click(screen.getByRole("button", {name: "Skip"}))

        fireEvent.click(screen.getByRole("button", {name: "Change the answer to Meeting length"}))

        expect(badge().textContent).toBe("1 of 3")
    })
})

describe("keys between questions", () => {
    it("moves ⌘→ only to a question already seen, and ⌘← ⌘→ from a field's edges", () => {
        renderQuestion(STEPPED)
        press("ArrowRight", {metaKey: true})
        expect(badge().textContent).toBe("1 of 3")

        press("1")
        const who = screen.getByRole("textbox", {name: "Who should attend?"}) as HTMLInputElement
        fireEvent.change(who, {target: {value: "Dana"}})
        who.setSelectionRange(0, 0)
        fireEvent.keyDown(who, {key: "ArrowLeft", metaKey: true})
        expect(badge().textContent).toBe("1 of 3")

        press("ArrowRight", {metaKey: true})
        const back = screen.getByRole("textbox", {name: "Who should attend?"}) as HTMLInputElement
        back.setSelectionRange(2, 2)
        fireEvent.keyDown(back, {key: "ArrowLeft", metaKey: true})
        expect(badge().textContent).toBe("2 of 3")
    })

    it("puts focus on the first review row when the last question moves on", () => {
        renderQuestion(STEPPED)
        press("1")
        fireEvent.change(screen.getByRole("textbox", {name: "Who should attend?"}), {
            target: {value: "Dana"},
        })
        fireEvent.click(screen.getByRole("button", {name: "Next question"}))
        fireEvent.click(screen.getByRole("button", {name: "Skip"}))

        expect(document.activeElement?.hasAttribute("data-review-row")).toBe(true)
    })

    it("keeps Skip in the all-at-once form after the steps reached the review", () => {
        renderQuestion(STEPPED)
        press("1")
        fireEvent.change(screen.getByRole("textbox", {name: "Who should attend?"}), {
            target: {value: "Dana"},
        })
        fireEvent.click(screen.getByRole("button", {name: "Next question"}))
        fireEvent.click(screen.getByRole("button", {name: "Skip"}))
        fireEvent.click(screen.getByRole("radio", {name: "All questions"}))

        expect(screen.getByRole("button", {name: "Skip"})).toBeTruthy()
    })
})

describe("all at once", () => {
    it("says the count as plain header text, not as a badge", () => {
        renderQuestion(INVITE)
        expect(screen.getByText("3 questions").closest('[data-slot="badge"]')).toBeNull()
    })

    it("is the default without x-ag-stepper and sends every answer", () => {
        const {settle} = renderQuestion(INVITE)
        expect(screen.queryByText(/^Question \d of \d$/)).toBeNull()
        expect(screen.getByText("3 questions")).toBeTruthy()

        fireEvent.click(screen.getByRole("radio", {name: "30 min"}))
        fireEvent.change(screen.getByRole("textbox", {name: "Who should attend?"}), {
            target: {value: "Lee"},
        })
        fireEvent.click(screen.getByRole("button", {name: "Send answers"}))

        expect(lastOutput(settle)).toMatchObject({content: {length: "30 min", who: "Lee"}})
    })

    it("numbers each question in 500 weight", () => {
        renderQuestion(INVITE)

        const first = document.querySelector("[data-question-label] p")
        expect(first?.textContent).toBe("1. Meeting length")
        expect(first?.className).toContain("font-medium")
    })

    it("puts each problem under its question, counts them, and focuses the first", async () => {
        const {settle} = renderQuestion(INVITE)

        fireEvent.click(screen.getByRole("button", {name: "Send answers"}))

        expect(settle).not.toHaveBeenCalled()
        expect(screen.getByText("Pick one to continue")).toBeTruthy()
        expect(screen.getByText("This one is required")).toBeTruthy()
        expect(screen.getByText("2 answers need a fix")).toBeTruthy()
        await new Promise((resolve) => requestAnimationFrame(resolve))
        expect(
            document.activeElement?.closest("[data-question]")?.getAttribute("data-question"),
        ).toBe("length")
    })

    it("switches to one at a time, keeps the answers, clears the problems and remembers the pick", () => {
        renderQuestion(INVITE)
        fireEvent.click(screen.getByRole("radio", {name: "60 min"}))
        fireEvent.click(screen.getByRole("button", {name: "Send answers"}))

        fireEvent.click(screen.getByRole("radio", {name: "One at a time"}))

        expect(storage.getItem(ELICITATION_LAYOUT_KEY)).toBe("one")
        expect(badge().textContent).toBe("2 of 3")
        expect(screen.queryByText("This one is required")).toBeNull()
        fireEvent.click(screen.getByRole("button", {name: "Previous question"}))
        expect(screen.getByRole("radio", {name: /60 min/}).getAttribute("aria-checked")).toBe(
            "true",
        )
    })

    it("lets the person's saved pick win over x-ag-stepper", () => {
        storage.setItem(ELICITATION_LAYOUT_KEY, "all")
        renderQuestion(STEPPED)

        expect(screen.queryByText(/^Question \d of \d$/)).toBeNull()
    })
})

describe("the builder's choice form", () => {
    it("shows every decision with the recommended option picked, and sends the note", () => {
        const {settle} = renderQuestion(CHOICE_FORM_INPUT)
        expect(
            screen.getByRole("radio", {name: /^On every new ticket/}).getAttribute("aria-checked"),
        ).toBe("true")

        fireEvent.change(screen.getByRole("textbox", {name: "Anything else I should know?"}), {
            target: {value: CHOICE_FORM_NOTES},
        })
        press("Enter", {metaKey: true})

        expect(lastOutput(settle)).toEqual({
            action: "accept",
            content: {trigger: "new_ticket", reply: "draft", notes: CHOICE_FORM_NOTES},
            humanFriendlyMessage: "Provided the requested input.",
        })
    })

    it("skips the question in focus with Skip, marks it, and moves to the next one", () => {
        const {settle} = renderQuestion(CHOICE_FORM_INPUT)
        const question = (name: string) => document.querySelector(`[data-question="${name}"]`)!

        fireEvent.focus(screen.getByRole("radio", {name: /^On every new ticket/}))
        fireEvent.click(screen.getByRole("button", {name: "Skip"}))

        expect(question("trigger").textContent).toContain("Skipped")
        expect(question("reply").contains(document.activeElement)).toBe(true)

        fireEvent.click(screen.getByRole("button", {name: "Skip"}))
        expect(question("reply").textContent).toContain("Skipped")
        const notes = screen.getByRole("textbox", {name: "Anything else I should know?"})
        expect(document.activeElement).toBe(notes)

        fireEvent.change(notes, {target: {value: CHOICE_FORM_NOTES}})
        expect(question("trigger").textContent).toContain("Skipped")
        press("Enter", {metaKey: true})
        expect(lastOutput(settle)).toMatchObject({
            action: "accept",
            content: {notes: CHOICE_FORM_NOTES},
        })
        expect(lastOutput(settle)?.content).not.toHaveProperty("trigger")
    })
})
