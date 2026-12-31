/**
 * @vitest-environment jsdom
 *
 * The question form's answer state: navigation, validation codes, skips, what is sent, drafts.
 */
import {buildElicitationSteps, type ElicitationForm} from "@agenta/shared/utils"
import {act, renderHook} from "@testing-library/react"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

import {useElicitationStepper} from "../../../src/hooks/useElicitationStepper"

const formOf = (properties: Record<string, unknown>, required: string[] = []): ElicitationForm =>
    buildElicitationSteps({
        message: "A few details",
        requestedSchema: {type: "object", properties, required},
    } as never)

const FIVE = formOf(
    {
        name: {type: "string", title: "Your name"},
        days: {type: "integer", title: "Days", minimum: 1, maximum: 90},
        colour: {type: "string", title: "Colour", enum: ["Red", "Blue", "Green"]},
        digest: {type: "boolean", title: "Digest"},
        note: {type: "string", title: "Note", format: "multiline"},
    },
    ["name", "colour"],
)

const setup = (form: ElicitationForm = FIVE, onComplete = vi.fn()) => {
    const view = renderHook(() => useElicitationStepper({form, toolCallId: "call_1", onComplete}))
    return {...view, onComplete}
}

/**
 * A persistence test owns its storage. Node 26 installs its own `localStorage` getter that shadows
 * jsdom's and reads back `undefined` unless the process was started with `--localstorage-file`, so
 * the ambient one cannot be relied on here (it is why `sessionMessages.test.ts` fails on Node 26).
 */
const installStorage = (): Storage => {
    let store = new Map<string, string>()
    const stub: Storage = {
        get length() {
            return store.size
        },
        clear: () => void (store = new Map()),
        getItem: (key) => store.get(key) ?? null,
        key: (index) => [...store.keys()][index] ?? null,
        removeItem: (key) => void store.delete(key),
        setItem: (key, value) => void store.set(key, String(value)),
    }
    Object.defineProperty(window, "localStorage", {value: stub, configurable: true})
    return stub
}

let storage: Storage

beforeEach(() => {
    storage = installStorage()
})

afterEach(() => {
    vi.useRealTimers()
})

describe("navigation", () => {
    it("starts on the first question and counts the whole form", () => {
        const {result} = setup()

        expect(result.current.step?.name).toBe("name")
        expect(result.current.position).toBe(1)
        expect(result.current.total).toBe(5)
        expect(result.current.isMultiStep).toBe(true)
        expect(result.current.canGoBack).toBe(false)
    })

    it("marks the last question, then shows the review", () => {
        const {result} = setup()

        act(() => result.current.goTo(4))
        expect(result.current.isLastQuestion).toBe(true)

        act(() => result.current.goTo(5))
        expect(result.current.isReview).toBe(true)
        expect(result.current.step).toBeNull()
        // The counter stays inside the question range on the summary.
        expect(result.current.position).toBe(5)
    })

    it("clamps navigation to the form's ends", () => {
        const {result} = setup()

        act(() => result.current.back())
        expect(result.current.index).toBe(0)

        act(() => result.current.goTo(99))
        expect(result.current.index).toBe(5)
    })

    it("skips the review screen for a one-question form", () => {
        const onComplete = vi.fn()
        const {result} = setup(formOf({name: {type: "string"}}), onComplete)

        expect(result.current.isMultiStep).toBe(false)

        act(() => result.current.setValue("name", "Ada"))
        act(() => result.current.primary())
        expect(onComplete).toHaveBeenCalledWith({name: "Ada"})
    })
})

describe("a form the schema already answered", () => {
    const DEFAULTED = formOf({
        region: {type: "string", title: "Region", enum: ["eu", "us"], default: "eu"},
        retries: {type: "integer", title: "Retries", default: 3},
    })

    it("opens on question one with the defaults prefilled, not on a review claiming answers", () => {
        const {result} = setup(DEFAULTED)

        expect(result.current.isReview).toBe(false)
        expect(result.current.step?.name).toBe("region")
        expect(result.current.position).toBe(1)
        expect(result.current.values).toEqual({region: "eu", retries: 3})
    })

    it("sends the defaults once the user walks through them", () => {
        const {result, onComplete} = setup(DEFAULTED)

        act(() => result.current.primary())
        act(() => result.current.primary())
        expect(result.current.isReview).toBe(true)
        act(() => result.current.primary())

        expect(onComplete).toHaveBeenCalledWith({region: "eu", retries: 3})
    })

    it("has no review screen to open when there is only one question", () => {
        const {result} = setup(formOf({region: {type: "string", title: "Region", default: "eu"}}))

        expect(result.current.isReview).toBe(false)
    })
})

describe("validation", () => {
    it("blocks a required question and clears the error on the next answer", () => {
        const {result} = setup()

        act(() => result.current.primary())
        expect(result.current.error).toEqual({code: "required"})
        expect(result.current.index).toBe(0)

        act(() => result.current.setValue("name", "Ada"))
        expect(result.current.error).toBeNull()

        act(() => result.current.primary())
        expect(result.current.index).toBe(1)
    })

    it("reports pick-one on an enum", () => {
        const {result} = setup()

        act(() => result.current.goTo(1))
        act(() => result.current.primary())
        expect(result.current.error).toEqual({code: "pick-one"})
    })

    it("lets an optional question through untouched", () => {
        const {result} = setup()

        act(() => result.current.goTo(2))
        act(() => result.current.primary())
        expect(result.current.index).toBe(3)
    })

    it("enforces the schema's numeric bounds", () => {
        const {result} = setup()

        act(() => result.current.goTo(2))
        act(() => result.current.setValue("days", 200))
        act(() => result.current.primary())
        expect(result.current.error).toEqual({code: "max", limit: 90})
    })
})

describe("a pick", () => {
    it("moves on at once with the Next motion, no hold", () => {
        const {result} = setup()

        act(() => result.current.goTo(1))
        act(() => result.current.pick("colour", "Blue"))

        expect(result.current.values.colour).toBe("Blue")
        expect(result.current.step?.name).toBe("days")
        expect(result.current.motion).toBe("next")
        act(() => result.current.back())
        expect(result.current.motion).toBe("back")
    })
})

describe("submits on pick", () => {
    it("completes a one-question enum on the pick, with that pick as the content", () => {
        const {result, onComplete} = setup(
            formOf({colour: {type: "string", title: "Colour", enum: ["Red", "Blue"]}}),
        )

        expect(result.current.submitsOnPick).toBe(true)
        act(() => result.current.pick("colour", "Blue"))

        expect(onComplete).toHaveBeenCalledWith({colour: "Blue"})
    })

    it("completes a one-question boolean on the pick", () => {
        const {result, onComplete} = setup(formOf({proceed: {type: "boolean", title: "Proceed?"}}))

        expect(result.current.submitsOnPick).toBe(true)
        act(() => result.current.pick("proceed", false))

        expect(onComplete).toHaveBeenCalledWith({proceed: false})
    })

    it("is off for multi-question, multi-select and free-text forms", () => {
        expect(setup().result.current.submitsOnPick).toBe(false)
        expect(
            setup(
                formOf({
                    colours: {
                        type: "array",
                        title: "Colours",
                        items: {type: "string", enum: ["Red", "Blue"]},
                    },
                }),
            ).result.current.submitsOnPick,
        ).toBe(false)
        expect(
            setup(formOf({name: {type: "string", title: "Name"}})).result.current.submitsOnPick,
        ).toBe(false)
    })
})

describe("skip", () => {
    it("clears the value and advances", () => {
        const {result} = setup()

        act(() => result.current.setValue("name", "Ada"))
        act(() => result.current.skip())

        expect(result.current.values.name).toBeUndefined()
        expect(result.current.index).toBe(1)
        expect(result.current.answeredCount).toBe(0)
    })

    it("clears a schema default too — skipping means 'do not send this'", () => {
        const {result} = setup(formOf({tz: {type: "string", enum: ["UTC"], default: "UTC"}}))

        const tz = result.current.steps[0]
        expect(result.current.isAnswered(tz)).toBe(true)
        act(() => result.current.skip())
        expect(result.current.isAnswered(result.current.steps[0])).toBe(false)
    })
})

describe("skip on one question", () => {
    it("lets a one-question required form finish once its question is skipped", () => {
        // total === 1 has no next step to move to, so skip() leaves the index on the step it just
        // declined. Re-validating it there trapped the form with no way out.
        const onComplete = vi.fn()
        const {result} = setup(formOf({name: {type: "string"}}, ["name"]), onComplete)

        act(() => result.current.skip())
        act(() => result.current.primary())

        expect(result.current.error).toBeNull()
        expect(onComplete).toHaveBeenCalledWith({})
    })
})

describe("content", () => {
    it("sends exactly the answered keys", () => {
        const onComplete = vi.fn()
        const {result} = setup(FIVE, onComplete)

        act(() => result.current.setValue("name", "Ada"))
        act(() => result.current.setValue("days", 30))
        act(() => result.current.setValue("colour", "Blue"))
        act(() => result.current.setValue("digest", false))
        act(() => result.current.goTo(5))
        act(() => result.current.primary())

        expect(onComplete).toHaveBeenCalledWith({
            name: "Ada",
            days: 30,
            colour: "Blue",
            // `false` is an answer, not an absence.
            digest: false,
        })
    })

    it("counts answered and skipped for the review line", () => {
        const {result} = setup()

        act(() => result.current.setValue("name", "Ada"))
        act(() => result.current.setValue("colour", "Blue"))

        expect(result.current.answeredCount).toBe(2)
        expect(result.current.skippedCount).toBe(3)
    })
})

describe("draft", () => {
    it("clamps a draft saved against a bigger schema", () => {
        const five = setup(FIVE)
        // A draft with nothing in it is discarded on read, so give it a value the smaller schema
        // still asks about — otherwise this test passes without exercising the clamp at all.
        act(() => five.result.current.setValue("name", "Ada"))
        act(() => five.result.current.goTo(4))
        five.unmount()

        // The agent re-asked with one question. Landing past its only step rendered neither the
        // question nor a review, and the primary action completed without showing anything.
        const one = setup(formOf({name: {type: "string", title: "Your name"}}))

        expect(one.result.current.index).toBe(0)
        expect(one.result.current.step?.name).toBe("name")
        expect(one.result.current.isReview).toBe(false)
    })

    it("carries the skips, so a reload does not resurrect a skipped default", () => {
        const form = formOf({
            region: {type: "string", title: "Region", default: "eu"},
            note: {type: "string", title: "Note"},
        })
        const first = setup(form)
        expect(first.result.current.values).toEqual({region: "eu"})

        // Skipping a defaulted field clears it. Saving only the values would restore the default
        // on the next mount and submit an answer the user explicitly declined.
        act(() => first.result.current.skip())
        first.unmount()

        const second = setup(form)
        expect(second.result.current.answeredCount).toBe(0)
    })

    it("restores values and the user's place on remount", () => {
        vi.useFakeTimers()
        const first = setup()

        act(() => first.result.current.setValue("name", "Ada"))
        act(() => first.result.current.primary())
        act(() => void vi.advanceTimersByTime(500))
        first.unmount()
        vi.useRealTimers()

        const {result} = setup()
        expect(result.current.values.name).toBe("Ada")
        expect(result.current.index).toBe(1)
    })

    it("lands on the same question by name when the questions arrive in another order", () => {
        vi.useFakeTimers()
        const first = setup()
        act(() => first.result.current.setValue("name", "Ada"))
        act(() => first.result.current.goTo(1))
        expect(first.result.current.step?.name).toBe("colour")
        act(() => void vi.advanceTimersByTime(500))
        first.unmount()
        vi.useRealTimers()

        // The same call replayed from a transcript whose keys were re-sorted.
        const reordered = formOf({
            note: {type: "string", title: "Note", format: "multiline"},
            name: {type: "string", title: "Your name"},
            days: {type: "integer", title: "Days", minimum: 1, maximum: 90},
            digest: {type: "boolean", title: "Digest"},
            colour: {type: "string", title: "Colour", enum: ["Red", "Blue", "Green"]},
        })
        const {result} = setup(reordered)
        expect(result.current.step?.name).toBe("colour")
        expect(result.current.index).toBe(3)
        expect(result.current.values.name).toBe("Ada")
    })

    it("keeps an untouched card on whichever question comes first after a reorder", () => {
        const sortedOrder = formOf({budget: {type: "string"}, destination: {type: "string"}})
        const authoredOrder = buildElicitationSteps({
            message: "A few details",
            requestedSchema: {
                type: "object",
                properties: {budget: {type: "string"}, destination: {type: "string"}},
                "x-ag-order": ["destination", "budget"],
            },
        } as never)
        const {result, rerender} = renderHook(
            ({form}) => useElicitationStepper({form, toolCallId: "call_1", onComplete: vi.fn()}),
            {initialProps: {form: sortedOrder}},
        )
        expect(result.current.step?.name).toBe("budget")

        rerender({form: authoredOrder})
        expect(result.current.step?.name).toBe("destination")
        expect(result.current.position).toBe(1)
    })

    it("restarts a draft saved by position at question one, keeping its answers", () => {
        storage.setItem(
            "agenta:elicitation-draft:call_1",
            JSON.stringify({values: {name: "Ada"}, index: 3}),
        )

        const {result} = setup()
        expect(result.current.step?.name).toBe("name")
        expect(result.current.values.name).toBe("Ada")
    })

    it("keeps the draft when the form is sent, and never writes it back once discarded", () => {
        vi.useFakeTimers()
        const {result, unmount, onComplete} = setup(
            formOf({name: {type: "string"}, note: {type: "string"}}),
        )

        act(() => result.current.setValue("name", "Ada"))
        act(() => result.current.goTo(2))
        act(() => result.current.primary())
        expect(onComplete).toHaveBeenCalledWith({name: "Ada"})
        // Sent is not landed: a failed answer must find its values again.
        act(() => void vi.advanceTimersByTime(500))
        expect(storage.getItem("agenta:elicitation-draft:call_1")).not.toBeNull()

        act(() => result.current.discardDraft())
        unmount()
        expect(storage.getItem("agenta:elicitation-draft:call_1")).toBeNull()
    })

    it("discards a draft whose keys no longer match the schema", () => {
        storage.setItem(
            "agenta:elicitation-draft:call_1",
            JSON.stringify({values: {gone: "x"}, index: 3}),
        )

        const {result} = setup()
        expect(result.current.values.gone).toBeUndefined()
        expect(result.current.index).toBe(0)
    })

    it("survives a corrupt draft", () => {
        storage.setItem("agenta:elicitation-draft:call_1", "{not json")
        expect(() => setup()).not.toThrow()
    })
})
