// @vitest-environment jsdom
/**
 * The ideas of a new builder chat for a new agent (design D11): the onboarding answer stored in
 * this browser picks them, and a click fills the composer without sending.
 */
import {act} from "react"

import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it} from "vitest"

import {NewAgentIdeas} from "@/features/builder-page/NewAgentIdeas"
import {storeOnboardingPersona} from "@/features/onboarding/onboardingPersona"
;(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT: boolean}).IS_REACT_ACT_ENVIRONMENT =
    true

let host: HTMLDivElement
let root: Root
const seen = {filled: [] as string[], more: 0}

const render = () =>
    act(() =>
        root.render(
            <NewAgentIdeas
                userId="user-1"
                onFill={(text) => seen.filled.push(text)}
                onMoreIdeas={() => (seen.more += 1)}
            />,
        ),
    )
const labels = () => [...host.querySelectorAll("button")].map((button) => button.textContent)

beforeEach(() => {
    window.localStorage.clear()
    seen.filled = []
    seen.more = 0
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
})

afterEach(() => {
    act(() => root.unmount())
    host.remove()
})

describe("NewAgentIdeas", () => {
    it("gives an engineer the engineering ideas, then More ideas", () => {
        storeOnboardingPersona("user-1", "Engineer (AI, SWE, ML)")
        render()
        expect(labels()).toEqual([
            "Review my open pull requests",
            "Triage CI failures",
            "Turn merged PRs into release notes",
            "More ideas",
        ])
    })

    it("gives the first three onboarding starters with no stored answer", () => {
        render()
        expect(labels()).toEqual([
            "Summarize my unread email from today",
            "Draft a weekly update for my team",
            "Plan my week from my calendar",
            "More ideas",
        ])
    })

    it("gives the starters for another answer, and reads only this user's answer", () => {
        storeOnboardingPersona("user-1", "Founder or Executive")
        storeOnboardingPersona("user-2", "Engineer (AI, SWE, ML)")
        render()
        expect(labels()[0]).toBe("Summarize my unread email from today")
    })

    it("fills the composer with the idea and does not send it", () => {
        render()
        act(() => host.querySelector("button")?.click())
        expect(seen.filled).toEqual(["Summarize my unread email from today"])
        act(() => [...host.querySelectorAll("button")].at(-1)?.click())
        expect(seen.more).toBe(1)
    })
})
