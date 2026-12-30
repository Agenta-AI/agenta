/** Names from before the name rule stay editable: they are stored as their slug. */
import {expect, it, vi} from "vitest"

vi.mock("@agenta/entity-ui/drill-in", async () => (await import("./drillInMock")).drillInMock)

import {draftSkillName, toRegistryDraft} from "../../src/skillDraft"

it("stores a valid name as typed, any other as its slug", () => {
    expect(draftSkillName({name: "weekly-report"})).toBe("weekly-report")
    expect(draftSkillName({name: "My_Skill "})).toBe("my-skill")
    expect(draftSkillName({name: "a".repeat(80)})).toHaveLength(64)
    expect(draftSkillName({name: "!!"})).toBe("")
})

it("opens an old registry name as a name that Save takes", () => {
    expect(toRegistryDraft({name: "My_Skill"}).name).toBe("my-skill")
    expect(toRegistryDraft({name: "!!"}).name).toBe("!!")
})
