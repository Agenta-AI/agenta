/** The chips of the all-at-once layout: Other text that passes through a listed option. */
import {buildElicitationSteps} from "@agenta/shared/utils"
import {cleanup, fireEvent, render, screen, within} from "@testing-library/react"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

import {ElicitationChoiceChips} from "../../../src/components/elicitation/ElicitationChoiceChips"

import {installStorage, lastOutput, renderQuestion} from "./questionHelpers"

const PROPOSAL = {
    message: "A few choices before I build.",
    requestedSchema: {
        type: "object",
        properties: {
            source: {type: "string", title: "How does it find new posts?", enum: ["daily", "link"]},
            include: {
                type: "array",
                title: "What can a post include?",
                items: {type: "string", enum: ["link", "hashtags", "image"]},
            },
        },
        required: ["source"],
    },
}

const question = (name: string) =>
    within(document.querySelector(`[data-question="${name}"]`) as HTMLElement)

beforeEach(() => {
    installStorage()
})
afterEach(cleanup)

describe("Other in the chips", () => {
    it("keeps typing in Other when the text passes through a listed option", () => {
        const {settle} = renderQuestion(PROPOSAL)
        const source = question("source")

        fireEvent.click(source.getByRole("radio", {name: "Other…"}))
        const field = source.getByRole("textbox", {name: "Other"}) as HTMLInputElement
        fireEvent.change(field, {target: {value: "link"}})
        expect(source.getByRole("radio", {name: "link"}).getAttribute("aria-checked")).toBe("false")
        fireEvent.change(field, {target: {value: "links only"}})
        fireEvent.click(screen.getByRole("button", {name: "Send answers"}))

        expect(lastOutput(settle)).toMatchObject({content: {source: "links only"}})
    })

    it("keeps a pick-any Other draft apart from the options it passes through", () => {
        const {settle} = renderQuestion(PROPOSAL)
        const include = question("include")
        fireEvent.click(include.getByRole("checkbox", {name: "image"}))
        fireEvent.click(include.getByRole("checkbox", {name: "Other…"}))
        const field = include.getByRole("textbox", {name: "Other"})

        fireEvent.change(field, {target: {value: "link"}})
        fireEvent.change(field, {target: {value: "links only"}})
        fireEvent.click(question("source").getByRole("radio", {name: "daily"}))
        fireEvent.click(screen.getByRole("button", {name: "Send answers"}))

        expect(lastOutput(settle)).toMatchObject({content: {include: ["image", "links only"]}})
    })

    it("keeps a typed Other answer that arrives after mount when Other is pressed", () => {
        // A draft restores its answers in an effect, after the chips mounted.
        const step = buildElicitationSteps(PROPOSAL as never).steps.find(
            (candidate) => candidate.name === "source",
        )!
        const onChange = vi.fn()
        const props = {step, labelledBy: "label", onChange}
        const {rerender} = render(<ElicitationChoiceChips {...props} value={undefined} />)
        rerender(<ElicitationChoiceChips {...props} value="weekly digest" />)

        fireEvent.click(screen.getByRole("radio", {name: "Other…"}))

        expect(onChange).not.toHaveBeenCalled()
        expect((screen.getByRole("textbox", {name: "Other"}) as HTMLInputElement).value).toBe(
            "weekly digest",
        )
    })
})
