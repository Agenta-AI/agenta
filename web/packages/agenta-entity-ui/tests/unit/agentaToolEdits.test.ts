/**
 * The Agenta tools form keeps only the tools the person edited (spec `agent-approval-rules`, design
 * risk "An open Agenta tools view"). Save applies those keys to the LATEST map, so a checkbox grant
 * on another tool, made while the view was open, survives the Save.
 */
import {describe, expect, it} from "vitest"

import {
    agentaToolEditsBetween,
    applyAgentaToolEdits,
} from "../../src/DrillInView/SchemaControls/agentTemplate/agentaToolEdits"
import {BUILDER_CONFIG_SCOPE} from "../../src/DrillInView/SchemaControls/agentTemplate/agentConfigScope"

describe("the Agenta tools form edits", () => {
    it("records only the tools whose value changed, with null for off", () => {
        expect(
            agentaToolEditsBetween(
                {start_session: "ask", rename_session: "allow"},
                {start_session: "allow", list_sessions: "ask"},
            ),
        ).toEqual({start_session: "allow", rename_session: null, list_sessions: "ask"})
    })

    it("a grant made while the form was open survives its Save", () => {
        const opened = {start_session: "ask", commit_revision: "ask"} as const
        // The person turns rename on in the form.
        const edits = agentaToolEditsBetween(opened, {...opened, rename_session: "allow"})
        // Meanwhile the card's checkbox allows start_session in the configuration.
        const latest = {start_session: "allow", commit_revision: "ask"} as const
        expect(applyAgentaToolEdits(latest, edits)).toEqual({
            start_session: "allow",
            commit_revision: "ask",
            rename_session: "allow",
        })
    })

    it("an edit to the same tool in the form wins", () => {
        const edits = {start_session: "ask" as const}
        expect(applyAgentaToolEdits({start_session: "allow"}, edits)).toEqual({
            start_session: "ask",
        })
    })

    it("off removes the tool from the map", () => {
        expect(applyAgentaToolEdits({start_session: "ask"}, {start_session: null})).toEqual({})
    })
})

describe("the builder config scope", () => {
    it("shows Model, Integrations, MCP servers, Secrets, Skills and Advanced only", () => {
        expect([...BUILDER_CONFIG_SCOPE.sections].sort()).toEqual(
            ["advanced", "mcp", "model-harness", "secrets", "skills", "tools"].sort(),
        )
        expect([...BUILDER_CONFIG_SCOPE.advancedParts]).toEqual(["agentaTools"])
        expect(BUILDER_CONFIG_SCOPE.agentaToolsFixed).toBe(true)
    })

    it("locks the builder's own skills, and only those", () => {
        expect(BUILDER_CONFIG_SCOPE.isOwnedSkill({name: "builder-learning"})).toBe(true)
        expect(BUILDER_CONFIG_SCOPE.isOwnedSkill({name: "builder-manage-project-agents"})).toBe(true)
        expect(BUILDER_CONFIG_SCOPE.isOwnedSkill({name: "team-style-guide"})).toBe(false)
        expect(BUILDER_CONFIG_SCOPE.isOwnedSkill(null)).toBe(false)
    })
})
