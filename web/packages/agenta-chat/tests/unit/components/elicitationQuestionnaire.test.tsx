/**
 * @vitest-environment jsdom
 *
 * The question card's one-screen layout: every question of a form at once, options as chips, one
 * Accept for the whole form, and the switch back to one question at a time.
 */
import {buildElicitationSteps} from "@agenta/shared/utils"
import {cleanup, fireEvent, render, screen, within} from "@testing-library/react"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

import {ElicitationChoiceChips} from "../../../src/components/elicitation/ElicitationChoiceChips"
import {ElicitationDock} from "../../../src/components/ElicitationDock"
import type {ElicitationDockState} from "../../../src/hooks/useElicitationDock"
import {ELICITATION_LAYOUT_KEY} from "../../../src/hooks/useElicitationLayout"
import type {ClientToolMeta} from "../../../src/skin"

const metaWith = (input: unknown): ClientToolMeta =>
    ({
        toolCallId: "call_q",
        toolName: "__ag__request_input",
        renderKind: "elicitation",
        state: "input-available",
        input,
        output: undefined,
        settled: false,
        part: {} as never,
    }) as ClientToolMeta

/** The builder's form shape: two decisions with a recommended default, a multiple choice, and
 * the optional free text last. */
const PROPOSAL = {
    message: "A few choices before I build.",
    requestedSchema: {
        type: "object",
        properties: {
            poster: {
                type: "string",
                title: "Who posts on LinkedIn?",
                oneOf: [
                    {
                        const: "you",
                        title: "You post the draft (recommended)",
                        description: "You read every post before it goes out.",
                    },
                    {
                        const: "agent",
                        title: "The agent posts on its own",
                        description: "Hands-off.",
                    },
                ],
                default: "you",
            },
            source: {
                type: "string",
                title: "How does it find new posts?",
                enum: ["daily", "link"],
            },
            include: {
                type: "array",
                title: "What can a post include?",
                items: {type: "string", enum: ["link", "hashtags", "image"]},
            },
            notes: {type: "string", title: "Anything to change?", format: "multiline"},
        },
        required: ["poster", "source"],
    },
}

const ONE_QUESTION = {
    message: "One detail",
    requestedSchema: {
        type: "object",
        properties: {colour: {type: "string", title: "Colour", enum: ["Red", "Blue"]}},
    },
}

let store: Map<string, string>

afterEach(cleanup)

beforeEach(() => {
    store = new Map<string, string>()
    const stub: Storage = {
        get length() {
            return store.size
        },
        clear: () => void store.clear(),
        getItem: (key) => store.get(key) ?? null,
        key: (index) => [...store.keys()][index] ?? null,
        removeItem: (key) => void store.delete(key),
        setItem: (key, value) => void store.set(key, String(value)),
    }
    Object.defineProperty(window, "localStorage", {value: stub, configurable: true})
})

const setup = (input: unknown = PROPOSAL) => {
    const onOutput = vi.fn()
    const meta = metaWith(input)
    const elicits: ElicitationDockState = {
        open: true,
        front: meta,
        queue: [meta],
        shortcutsEnabled: true,
        dismiss: vi.fn(async () => undefined),
    }
    const view = render(<ElicitationDock elicits={elicits} onOutput={onOutput} />)
    return {...view, onOutput}
}

const chip = (name: string) => screen.getByRole("radio", {name: new RegExp(`^${name}`)})

describe("all questions on one screen", () => {
    it("is the default for a form of several questions", () => {
        const {container} = setup()

        expect(container.textContent).toContain("1. Who posts on LinkedIn?")
        expect(container.textContent).toContain("4. Anything to change?")
        expect(screen.queryByText("1/4")).toBeNull()
        expect(screen.getByText("Accept")).toBeTruthy()
    })

    it("shows options as chips, with the default picked", () => {
        setup()

        expect(chip("You post the draft").getAttribute("aria-checked")).toBe("true")
        expect(chip("The agent posts").getAttribute("aria-checked")).toBe("false")
        expect(screen.getAllByRole("checkbox").map((item) => item.textContent)).toEqual([
            "link",
            "hashtags",
            "image",
            "Other…",
        ])
    })

    it("shows the picked option's description, and the hovered one's while pointed at", () => {
        const {container} = setup()
        const line = () =>
            container.querySelector("[data-elicitation-description]")?.textContent ?? ""

        expect(line()).toBe("You read every post before it goes out.")
        fireEvent.pointerEnter(chip("The agent posts"))
        expect(line()).toBe("Hands-off.")
        fireEvent.pointerLeave(chip("The agent posts"))
        expect(line()).toBe("You read every post before it goes out.")
    })

    it("sends every answer on Accept", () => {
        const {onOutput} = setup()

        fireEvent.click(chip("daily"))
        fireEvent.click(screen.getByRole("checkbox", {name: "link"}))
        fireEvent.click(screen.getByRole("checkbox", {name: "image"}))
        fireEvent.click(screen.getByText("Accept"))

        expect(onOutput).toHaveBeenCalledTimes(1)
        expect(onOutput.mock.calls[0][0].output).toMatchObject({
            action: "accept",
            content: {poster: "you", source: "daily", include: ["link", "image"]},
        })
    })

    it("blocks Accept on an empty required question and says which one", () => {
        const {onOutput, container} = setup()

        fireEvent.click(screen.getByText("Accept"))

        expect(onOutput).not.toHaveBeenCalled()
        const question = container.querySelector('[data-elicitation-question="source"]')
        expect(question?.textContent).toContain("Pick one to continue")
        expect(container.textContent).toContain("Answer question 2 to send")

        fireEvent.click(chip("link"))
        expect(question?.textContent).not.toContain("Pick one to continue")
        expect(container.textContent).not.toContain("Answer question 2 to send")
    })

    it("accepts on Cmd+Enter from anywhere in the card", () => {
        const {onOutput, container} = setup()

        fireEvent.click(chip("daily"))
        const card = container.querySelector("[data-elicitation-card]") as HTMLElement
        fireEvent.keyDown(card, {key: "Enter", metaKey: true})

        expect(onOutput.mock.calls[0][0].output).toMatchObject({action: "accept"})
    })

    it("declines the whole form on Skip", () => {
        const {onOutput} = setup()

        fireEvent.click(screen.getByText("Skip"))

        expect(onOutput.mock.calls[0][0].output).toMatchObject({action: "decline"})
    })

    it("does not send on Enter in a field", () => {
        const {onOutput} = setup()

        fireEvent.keyDown(screen.getByLabelText("Anything to change?"), {key: "Enter"})

        expect(onOutput).not.toHaveBeenCalled()
    })

    it("moves and picks with the arrow keys on a single choice", () => {
        setup()

        fireEvent.keyDown(chip("You post the draft"), {key: "ArrowRight"})

        expect(chip("The agent posts").getAttribute("aria-checked")).toBe("true")
        expect(document.activeElement).toBe(chip("The agent posts"))
    })

    it("opens a field for Other… and sends what is typed", () => {
        const {onOutput, container} = setup()
        const source = within(
            container.querySelector('[data-elicitation-question="source"]') as HTMLElement,
        )

        fireEvent.click(source.getByRole("radio", {name: "Other…"}))
        fireEvent.change(source.getByLabelText("Other — type a value"), {
            target: {value: "Every Monday"},
        })
        fireEvent.click(screen.getByText("Accept"))

        expect(onOutput.mock.calls[0][0].output).toMatchObject({
            content: {poster: "you", source: "Every Monday"},
        })
    })
})

describe("the layout switch", () => {
    it("moves to one question at a time, keeps the answers and remembers the pick", () => {
        const {container} = setup()

        fireEvent.click(chip("daily"))
        fireEvent.click(screen.getByRole("radio", {name: "One at a time"}))

        expect(store.get(ELICITATION_LAYOUT_KEY)).toBe("one")
        expect(screen.getByText("1/4")).toBeTruthy()

        fireEvent.click(screen.getByRole("radio", {name: "All questions"}))
        expect(store.get(ELICITATION_LAYOUT_KEY)).toBe("all")
        expect(chip("daily").getAttribute("aria-checked")).toBe("true")
        expect(container.textContent).toContain("4. Anything to change?")
    })

    it("opens one at a time when the agent sets x-ag-stepper and the person has no pick", () => {
        setup({
            ...PROPOSAL,
            requestedSchema: {...PROPOSAL.requestedSchema, "x-ag-stepper": true},
        })

        expect(screen.getByText("1/4")).toBeTruthy()
    })

    it("lets the person's saved pick win over x-ag-stepper", () => {
        store.set(ELICITATION_LAYOUT_KEY, "all")
        setup({
            ...PROPOSAL,
            requestedSchema: {...PROPOSAL.requestedSchema, "x-ag-stepper": true},
        })

        expect(screen.queryByText("1/4")).toBeNull()
        expect(screen.getByText("Accept")).toBeTruthy()
    })

    it("is not offered for a form of one question", () => {
        setup(ONE_QUESTION)

        expect(screen.queryByRole("radio", {name: "All questions"})).toBeNull()
    })
})

describe("edge cases", () => {
    it("keeps typing in Other when the text passes through a listed option", () => {
        const {onOutput, container} = setup()
        const source = within(
            container.querySelector('[data-elicitation-question="source"]') as HTMLElement,
        )

        fireEvent.click(source.getByRole("radio", {name: "Other…"}))
        const field = source.getByLabelText("Other — type a value") as HTMLInputElement
        fireEvent.change(field, {target: {value: "link"}})
        expect(field.value).toBe("link")
        expect(source.getByRole("radio", {name: "link"}).getAttribute("aria-checked")).toBe("false")
        fireEvent.change(field, {target: {value: "links only"}})
        fireEvent.click(screen.getByText("Accept"))

        expect(onOutput.mock.calls[0][0].output).toMatchObject({
            content: {source: "links only"},
        })
    })

    it("marks the failing question invalid and points to its message", () => {
        const {container} = setup()

        fireEvent.click(screen.getByText("Accept"))

        const question = container.querySelector(
            '[data-elicitation-question="source"]',
        ) as HTMLElement
        const group = within(question).getByRole("radiogroup")
        expect(group.getAttribute("aria-invalid")).toBe("true")
        const message = document.getElementById(group.getAttribute("aria-errormessage") ?? "")
        expect(message?.textContent).toBe("Pick one to continue")
    })

    it("keeps a multiple choice Other draft apart from the options it passes through", () => {
        const {onOutput, container} = setup()
        const include = within(
            container.querySelector('[data-elicitation-question="include"]') as HTMLElement,
        )
        fireEvent.click(include.getByRole("checkbox", {name: "image"}))
        fireEvent.click(include.getByRole("checkbox", {name: "Other…"}))
        const field = include.getByLabelText("Other — type a value") as HTMLInputElement

        fireEvent.change(field, {target: {value: "link"}})
        expect(field.value).toBe("link")
        fireEvent.change(field, {target: {value: "links only"}})
        fireEvent.click(
            within(
                container.querySelector('[data-elicitation-question="source"]') as HTMLElement,
            ).getByRole("radio", {name: "daily"}),
        )
        fireEvent.click(screen.getByText("Accept"))

        expect(onOutput.mock.calls[0][0].output).toMatchObject({
            content: {include: ["image", "links only"]},
        })
    })

    it("keeps a typed Other answer that arrives after mount when Other is pressed", () => {
        // A draft restores its answers in an effect, after the chip row has mounted.
        const step = buildElicitationSteps(PROPOSAL as never).steps.find(
            (candidate) => candidate.name === "source",
        )!
        const onChange = vi.fn()
        const props = {step, labelledBy: "label", onChange}
        const {rerender} = render(<ElicitationChoiceChips {...props} value={undefined} />)
        rerender(<ElicitationChoiceChips {...props} value="weekly digest" />)

        fireEvent.click(screen.getByRole("radio", {name: "Other…"}))

        expect(onChange).not.toHaveBeenCalled()
        expect((screen.getByLabelText("Other — type a value") as HTMLInputElement).value).toBe(
            "weekly digest",
        )
    })

    it("lets Enter on the layout switch switch, not answer the question", () => {
        store.set(ELICITATION_LAYOUT_KEY, "one")
        const {onOutput} = setup()
        const all = screen.getByRole("radio", {name: "All questions"})

        fireEvent.keyDown(all, {key: "Enter"})

        expect(screen.getByText("1/4")).toBeTruthy()
        expect(onOutput).not.toHaveBeenCalled()
    })
})
