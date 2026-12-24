// @vitest-environment jsdom
import {cleanup, fireEvent, render, screen} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import {ScopeSwitch} from "../../../src/composed"

afterEach(cleanup)

const names = () => screen.getAllByRole("radio").map((each) => each.textContent)

describe("ScopeSwitch", () => {
    it("draws only the levels the surface allows, narrow to wide", () => {
        render(<ScopeSwitch value="me" levels={["project", "me"]} onChange={() => undefined} />)
        expect(screen.getByRole("radiogroup", {name: "Who can use it"})).toBeTruthy()
        expect(names().map((text) => /^(Only me|Project)/.exec(text ?? "")?.[0])).toEqual([
            "Only me",
            "Project",
        ])
    })

    it("a blocked level shows, and cannot be picked", () => {
        const onChange = vi.fn()
        render(
            <ScopeSwitch
                value="me"
                levels={["me", "project", "organization"]}
                blocked={{organization: "Only an owner can share with the organization"}}
                onChange={onChange}
            />,
        )
        fireEvent.click(screen.getByRole("radio", {name: /Organization/}))
        expect(onChange).not.toHaveBeenCalled()
        fireEvent.click(screen.getByRole("radio", {name: /Project/}))
        expect(onChange).toHaveBeenCalledWith("project")
    })
})
