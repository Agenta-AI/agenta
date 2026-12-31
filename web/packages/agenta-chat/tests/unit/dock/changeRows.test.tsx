import {cleanup, fireEvent, render, screen} from "@testing-library/react"
import {afterEach, describe, expect, it} from "vitest"

import type {ChangeBlock} from "../../../src/components/ChangeSections"
import {ChangeRows} from "../../../src/dock/change/ChangeRows"

afterEach(cleanup)

const RISK = "The agent runs Web search without asking."

const block: ChangeBlock = {
    title: "Permissions",
    path: ["Tools", "Web search"],
    section: "tools",
    changes: [
        {
            title: "Permissions",
            path: ["Tools", "Web search"],
            section: "tools",
            detail: {kind: "value_change", old: "ask", new: "allow"},
            effect: "version",
            risks: [{kind: "fewer_approvals", message: RISK}],
        },
    ],
    risks: [{kind: "fewer_approvals", message: RISK}],
    fails: false,
}

describe("change rows", () => {
    it("draws a risk inside its closed row, with a warning icon, and hides it when the row opens", () => {
        render(<ChangeRows blocks={[block]} startOpen={false} />)
        const row = screen.getByRole("button", {expanded: false})
        const risk = screen.getByText(RISK)
        expect(row.contains(risk)).toBe(true)
        expect(risk.querySelector("svg")).toBeTruthy()
        expect(row.className).toContain("rounded-sm")
        fireEvent.click(row)
        expect(screen.queryByText(RISK)).toBeNull()
    })
})
