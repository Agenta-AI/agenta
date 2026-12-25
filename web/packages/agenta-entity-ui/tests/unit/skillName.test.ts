/** Mirrors the SDK's pydantic rules: a name the SDK rejects must be rejected here too. */
import {describe, expect, it} from "vitest"

import {
    skillDraftInvalid,
    skillNameProblem,
    slugifySkillName,
} from "../../src/DrillInView/SchemaControls/skillName"

describe("skillNameProblem", () => {
    it("accepts the lowercase-hyphen slugs the harness requires", () => {
        for (const name of ["my-skill", "a", "skill1", "a-b-c9", "123", "a".repeat(64)])
            expect(skillNameProblem(name), name).toBeNull()
    })

    it("rejects the shapes pydantic rejects, spaces at the ends included", () => {
        const names = ["Weather", "my_skill", "my skill", "-lead", "trail-", "a--b", "a.b", "a "]
        for (const name of names) expect(skillNameProblem(name), name).toBe("format")
        expect(skillNameProblem("a".repeat(65))).toBe("tooLong")
    })

    it("rejects values that are not text instead of coercing them", () => {
        // pydantic's `name: str` refuses 123 outright, but String(123) is "123", a valid slug.
        for (const value of [123, true, {}, []])
            expect(skillNameProblem(value), JSON.stringify(value)).toBe("format")
        for (const value of [null, undefined, "", "  "])
            expect(skillNameProblem(value)).toBe("missing")
    })
})

describe("slugifySkillName", () => {
    it("makes a name that passes from a human-written one", () => {
        expect(slugifySkillName(" My Skill ")).toBe("my-skill")
        expect(slugifySkillName("Release Notes!")).toBe("release-notes")
        expect(slugifySkillName("Café Notes")).toBe("cafe-notes")
    })
})

describe("skillDraftInvalid", () => {
    const draft = {name: "my-skill", description: "when to use it", body: "# do this"}

    it("wants a name, a description and a body within the SDK's limits", () => {
        expect(skillDraftInvalid(draft)).toBe(false)
        const bad = [
            {name: "Weather"},
            {description: "  "},
            {description: 5},
            {description: "d".repeat(1025)},
            {body: ""},
            {body: "b".repeat(50_001)},
        ]
        for (const patch of bad)
            expect(skillDraftInvalid({...draft, ...patch}), Object.keys(patch)[0]).toBe(true)
    })

    it("counts characters as the SDK does: an emoji is one", () => {
        expect(skillDraftInvalid({...draft, description: "😀".repeat(1024)})).toBe(false)
    })
})
