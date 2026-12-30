/** The one path rule of a skill's bundled files; the SDK refuses what it refuses. */
import {describe, expect, it} from "vitest"

import {filePathProblem, hasBadFilePath} from "../../src/DrillInView/SchemaControls/skillFiles"

describe("filePathProblem", () => {
    it("names what is wrong with a path", () => {
        const cases = {
            "": "missing",
            "references/": "missing",
            "/abs.py": "slash",
            "C:/x.py": "slash",
            "a\\b.py": "slash",
            "a//b.py": "slash",
            "../x.py": "plain",
            "a/./b.py": "plain",
            "SKILL.md": "skillMd",
            "skill.MD": "skillMd",
            [`${"a".repeat(256)}`]: "tooLong",
            "scripts/run.py": null,
            "docs/SKILL.md": null,
        }
        for (const [path, problem] of Object.entries(cases))
            expect(filePathProblem(path), path).toBe(problem)
    })

    it("refuses a path that another file has", () => {
        expect(filePathProblem("a.md", new Set(["a.md"]))).toBe("duplicate")
    })
})

describe("hasBadFilePath", () => {
    it("finds two files with one path", () => {
        expect(hasBadFilePath([{path: "a.md"}, {path: "b.md"}])).toBe(false)
        expect(hasBadFilePath([{path: "a.md"}, {path: "a.md"}])).toBe(true)
    })
})
