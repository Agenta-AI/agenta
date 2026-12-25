/**
 * The drive list writes of the agent configuration: what `drives` and `home_drive` hold after an
 * attach, an access change and a remove.
 */
import {describe, expect, it} from "vitest"

import {
    attachAgentDrive,
    removeAgentDrive,
    setAgentDriveAccess,
} from "../../src/drive/agentDriveEdits"

const listed = {
    model: "m",
    drives: [
        {slug: "docs-qa-files", access: "read-write"},
        {slug: "price-lists", access: "read"},
    ],
    home_drive: "docs-qa-files",
}

describe("attachAgentDrive", () => {
    it("appends the entry to a listed configuration", () => {
        const next = attachAgentDrive(listed, {slug: "research-notes", access: "read"}, null)
        expect(next.drives).toEqual([
            {slug: "docs-qa-files", access: "read-write"},
            {slug: "price-lists", access: "read"},
            {slug: "research-notes", access: "read"},
        ])
        expect(next.home_drive).toBe("docs-qa-files")
        expect(next.model).toBe("m")
    })

    it("keeps the legacy home drive first and names it home on the first attach", () => {
        const next = attachAgentDrive(
            {model: "m"},
            {slug: "price-lists", access: "read"},
            "docs-qa-files",
        )
        expect(next.drives).toEqual([
            {slug: "docs-qa-files", access: "read-write"},
            {slug: "price-lists", access: "read"},
        ])
        expect(next.home_drive).toBe("docs-qa-files")
    })

    it("keeps the legacy home read and write and named home when it is the entry", () => {
        const next = attachAgentDrive({}, {slug: "docs-qa-files", access: "read"}, "docs-qa-files")
        expect(next).toEqual({
            drives: [{slug: "docs-qa-files", access: "read-write"}],
            home_drive: "docs-qa-files",
        })
    })

    it("writes the entry alone when the agent has no drive of its own", () => {
        const next = attachAgentDrive({}, {slug: "price-lists", access: "read-write"}, null)
        expect(next).toEqual({drives: [{slug: "price-lists", access: "read-write"}]})
    })

    it("changes nothing for a slug that is already listed", () => {
        expect(attachAgentDrive(listed, {slug: "price-lists", access: "read-write"}, null)).toBe(
            listed,
        )
    })
})

describe("setAgentDriveAccess and removeAgentDrive", () => {
    it("changes the access of one entry", () => {
        expect(setAgentDriveAccess(listed, "price-lists", "read-write").drives).toEqual([
            {slug: "docs-qa-files", access: "read-write"},
            {slug: "price-lists", access: "read-write"},
        ])
    })

    it("removes one entry", () => {
        expect(removeAgentDrive(listed, "price-lists").drives).toEqual([
            {slug: "docs-qa-files", access: "read-write"},
        ])
    })

    it("never changes or removes the home drive", () => {
        expect(setAgentDriveAccess(listed, "docs-qa-files", "read")).toBe(listed)
        expect(removeAgentDrive(listed, "docs-qa-files")).toBe(listed)
    })
})
