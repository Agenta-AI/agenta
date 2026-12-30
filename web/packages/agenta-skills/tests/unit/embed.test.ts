import {describe, expect, it} from "vitest"

import {buildSkillEmbedEntry} from "../../src/embed"

describe("buildSkillEmbedEntry", () => {
    it("emits an artifact-level ref with a sibling name for latest", () => {
        const entry = buildSkillEmbedEntry({
            slug: "pdf-tools",
            workflowId: "wf-1",
            name: "PDF tools",
            description: "Extract and merge PDFs",
            mode: "latest",
        })

        expect(entry).toEqual({
            "@ag.embed": {
                "@ag.references": {workflow: {slug: "pdf-tools", id: "wf-1"}},
                // Without the selector the resolver inlines revision.data and the run fails.
                "@ag.selector": {path: "parameters.skill"},
            },
            name: "PDF tools",
            description: "Extract and merge PDFs",
        })
    })

    it("emits a revision-level ref with version for pinned", () => {
        const entry = buildSkillEmbedEntry({
            slug: "pdf-tools",
            name: "PDF tools",
            mode: "pinned",
            version: "3",
        })

        expect(entry["@ag.embed"]["@ag.references"]).toEqual({
            workflow_revision: {slug: "pdf-tools", version: "3"},
        })
        // The sibling name is REQUIRED: without it rows render the raw slug.
        expect(entry.name).toBe("PDF tools")
        expect(entry).not.toHaveProperty("description")
    })
})
