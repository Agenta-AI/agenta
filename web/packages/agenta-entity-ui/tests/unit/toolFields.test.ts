/** A tool with no view of its own, as form fields: nothing it cannot show may be lost on Save. */
import {describe, expect, it} from "vitest"

import {
    isFieldMissing,
    toolFields,
    withToolField,
} from "../../src/DrillInView/SchemaControls/agentTemplate/toolFields"

describe("toolFields", () => {
    const parameters = {type: "object", properties: {city: {type: "string"}}}
    const fn = {type: "function", function: {name: "weather", parameters}}

    it("keeps the parameters of a function tool when its description changes", () => {
        const next = withToolField(fn, ["function", "description"], "Reads the weather")
        expect(next).toEqual({
            type: "function",
            function: {name: "weather", parameters, description: "Reads the weather"},
        })
    })

    it("misses only the name of a function tool", () => {
        const empty = withToolField(fn, ["function", "name"], " ")
        expect(
            toolFields(empty)
                .filter(isFieldMissing)
                .map((field) => field.name),
        ).toEqual(["name"])
        expect(toolFields(fn).some(isFieldMissing)).toBe(false)
    })

    it("shows a setting by its type, and a nested one as fixed", () => {
        const tool = {type: "web_search", size: "high", max: 3, live: true, filters: {a: 1}}
        expect(toolFields(tool).map(({name, kind}) => [name, kind])).toEqual([
            ["size", "text"],
            ["max", "number"],
            ["live", "switch"],
            ["filters", "fixed"],
            ["permission", "permission"],
        ])
    })

    it("accepts a setting saved as null", () => {
        const fields = toolFields({type: "web_search", max: null})
        expect(fields.map(({name, kind}) => [name, kind])[0]).toEqual(["max", "number"])
        expect(fields.some(isFieldMissing)).toBe(false)
    })

    it("takes the permission out when it follows the agent", () => {
        const tool = {type: "web_search", permission: "ask"}
        expect(withToolField(tool, ["permission"], undefined)).toEqual({type: "web_search"})
    })
})
