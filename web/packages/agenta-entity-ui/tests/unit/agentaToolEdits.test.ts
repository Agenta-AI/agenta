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
import {
    BUILDER_CONFIG_SCOPE,
    isReadOnlyOpenedSkill,
} from "../../src/DrillInView/SchemaControls/agentTemplate/agentConfigScope"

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

    it("a tool turned back to its saved value keeps no edit, so a later grant survives", () => {
        // The form records each change against the configuration it shows over.
        const saved = {start_session: "ask"} as const
        const changed = agentaToolEditsBetween(saved, {start_session: "allow"})
        const reverted = agentaToolEditsBetween(
            saved,
            applyAgentaToolEdits(saved, {
                ...changed,
                start_session: "ask",
            }),
        )
        expect(reverted).toEqual({})
        // The card's checkbox then allows start_session; Save keeps it.
        expect(applyAgentaToolEdits({start_session: "allow"}, reverted)).toEqual({
            start_session: "allow",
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
    it("shows Model, Integrations, MCP servers, Secrets, Skills, Volumes and Advanced only", () => {
        expect([...BUILDER_CONFIG_SCOPE.sections].sort()).toEqual(
            ["advanced", "drives", "mcp", "model-harness", "secrets", "skills", "tools"].sort(),
        )
        expect([...BUILDER_CONFIG_SCOPE.advancedParts]).toEqual(["agentaTools"])
        expect(BUILDER_CONFIG_SCOPE.agentaToolsFixed).toBe(true)
    })

    it("locks the builder's own drive, and only reserved slugs", () => {
        expect(BUILDER_CONFIG_SCOPE.isOwnedDrive("__ag__builder__learning")).toBe(true)
        expect(BUILDER_CONFIG_SCOPE.isOwnedDrive("team-style-guide")).toBe(false)
    })

    it("locks the builder's own skills, and only those", () => {
        expect(BUILDER_CONFIG_SCOPE.isOwnedSkill({name: "builder-learning"})).toBe(true)
        expect(BUILDER_CONFIG_SCOPE.isOwnedSkill({name: "builder-manage-project-agents"})).toBe(
            true,
        )
        expect(BUILDER_CONFIG_SCOPE.isOwnedSkill({name: "team-style-guide"})).toBe(false)
        expect(BUILDER_CONFIG_SCOPE.isOwnedSkill(null)).toBe(false)
    })

    it("the item drawer locks the saved builder skill, never a new one typed with the prefix", () => {
        const skills = [{name: "builder-learning"}, {name: "team-style-guide"}]
        const scope = BUILDER_CONFIG_SCOPE
        expect(isReadOnlyOpenedSkill({mode: "edit", index: 0}, skills, scope)).toBe(true)
        expect(isReadOnlyOpenedSkill({mode: "edit", index: 1}, skills, scope)).toBe(false)
        expect(isReadOnlyOpenedSkill({mode: "create", index: -1}, skills, scope)).toBe(false)
    })
})
