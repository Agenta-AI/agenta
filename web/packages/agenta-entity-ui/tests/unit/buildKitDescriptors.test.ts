/** #6025: build-kit rows read as prose, never as the wire `op` or the internal type vocabulary. */
import {describe, expect, it} from "vitest"

import {
    describeBuildKitEmbed,
    describeBuildKitPlatformTool,
} from "../../src/DrillInView/SchemaControls/agentTemplate/buildKitDescriptors"

describe("describeBuildKitPlatformTool", () => {
    it("names a shipped op in the product's words, not its wire key", () => {
        const descriptor = describeBuildKitPlatformTool("commit_revision")
        expect(descriptor.name).toBe("Save changes")
        expect(descriptor.description).toBe("Saves an edit to this agent's setup as a new version.")
    })

    it("describes every row, so no entry is left unexplained", () => {
        for (const op of ["discover_tools", "test_run", "create_subscription", "list_deliveries"])
            expect(describeBuildKitPlatformTool(op).description).toBeTruthy()
    })

    it("humanizes an op the table does not know rather than showing snake_case", () => {
        const descriptor = describeBuildKitPlatformTool("pause_schedule")
        expect(descriptor.name).toBe("Pause schedule")
        expect(descriptor.description).toBeTruthy()
    })

    // Drives were renamed volumes, so the builder's tool list must not say "drive".
    it.each([
        ["create_drive", "Add a volume"],
        ["list_drives", "Check volumes"],
        ["list_agent_drives", "Check another agent's volumes"],
        ["read_drive", "Read a volume"],
        ["write_drive", "Write to a volume"],
    ])("names %s as %s, never as a drive", (op, name) => {
        const descriptor = describeBuildKitPlatformTool(op)
        expect(descriptor.name).toBe(name)
        expect(descriptor.description).not.toMatch(/drive/i)
    })

    it("carries no internal type tag and renders the name as prose", () => {
        const descriptor = describeBuildKitPlatformTool("query_spans")
        expect(descriptor.tags).toEqual([])
        expect(descriptor.monoName).toBe(false)
    })
})

describe("describeBuildKitEmbed", () => {
    it("words a known embed like the rest of the list", () => {
        expect(describeBuildKitEmbed("__ag__request_input", "Request input").name).toBe(
            "Ask you a question",
        )
        expect(describeBuildKitEmbed("__ag__request_secret", "Request secret").name).toBe(
            "Ask you for a secret",
        )
    })

    it("falls back to the wire name, then a humanized slug, for an embed it does not know", () => {
        expect(describeBuildKitEmbed("__ag__future", "Future thing").name).toBe("Future thing")
        // A skill's own name is a key as well.
        expect(describeBuildKitEmbed("__ag__x", "create-template").name).toBe("Create template")
        // Never the bare slug: `__ag__future_thing` on screen is the wire name again.
        expect(describeBuildKitEmbed("__ag__future_thing", undefined).name).toBe("Future thing")
    })
})
