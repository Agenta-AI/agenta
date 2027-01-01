import {describe, expect, it} from "vitest"

import {newDriveName, uniqueDriveName, validateDriveName} from "../../src/drive/driveNames"

describe("validateDriveName", () => {
    it("rejects empty, slashed, dot and clashing names", () => {
        expect(validateDriveName("  ", [])).toBe("empty")
        expect(validateDriveName("a/b", [])).toBe("slash")
        expect(validateDriveName("..", [])).toBe("reserved")
        expect(validateDriveName("a.md", ["a.md"])).toBe("taken")
    })
    it("counts a name's length in bytes, as the disk does", () => {
        expect(validateDriveName("a".repeat(255), [])).toBeNull()
        expect(validateDriveName("a".repeat(256), [])).toBe("long")
        expect(validateDriveName("é".repeat(128), [])).toBe("long")
    })
    it("lets a rename keep its own name", () => {
        expect(validateDriveName("a.md", ["a.md", "b.md"], "a.md")).toBeNull()
        expect(validateDriveName("b.md", ["a.md", "b.md"], "a.md")).toBe("taken")
    })
})

describe("uniqueDriveName / newDriveName", () => {
    it("suffixes before the extension until the name is free", () => {
        expect(uniqueDriveName("a.md", [])).toBe("a.md")
        expect(uniqueDriveName("a.md", ["a.md", "a 2.md"])).toBe("a 3.md")
        expect(uniqueDriveName("notes", ["notes"])).toBe("notes 2")
    })
    it("names a new entry", () => {
        expect(newDriveName("folder", ["untitled folder"])).toBe("untitled folder 2")
        expect(newDriveName("file", [])).toBe("untitled.md")
    })
})
