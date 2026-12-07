import {describe, expect, it, vi} from "vitest"

vi.mock(
    "@agenta/entities/drive",
    async () => import("../../../packages/agenta-entities/src/drive/driveTree"),
)

import {
    buildExportFileTree,
    builderExportMessage,
    exportSelection,
    folderCheckState,
    initialChoices,
    metadataProblems,
    placeSecrets,
    secretFolders,
    selectableLeaves,
    toggleLeaves,
} from "@/features/agents/agentExportSelection"

import {exportPreviewFixture} from "./agentExportFixture"

const nodeAt = (path: string) => {
    const {nodes} = buildExportFileTree(exportPreviewFixture().contents.agent_files)
    const walk = (list: typeof nodes): (typeof nodes)[number] | undefined => {
        for (const node of list) {
            if (node.path === path) return node
            const found = walk(node.children)
            if (found) return found
        }
    }
    return walk(nodes)!
}

describe("the agent files tree", () => {
    const {entries} = buildExportFileTree(exportPreviewFixture().contents.agent_files)

    it("expands a folder to its checkable leaf files only", () => {
        expect(selectableLeaves(nodeAt("guides"), entries)).toEqual([
            "guides/style-guide.md",
            "guides/tone.md",
        ])
    })

    it("offers nothing under an unselectable folder or file", () => {
        expect(selectableLeaves(nodeAt(".tools"), entries)).toEqual([])
        expect(selectableLeaves(nodeAt("reports/q1.pdf"), entries)).toEqual([])
        expect(selectableLeaves(nodeAt("reports"), entries)).toEqual([])
    })

    it("checks every leaf of a folder, then clears them, never sending the folder path", () => {
        const leaves = selectableLeaves(nodeAt("guides"), entries)
        const checked = toggleLeaves(leaves, new Set())
        expect([...checked].sort()).toEqual(["guides/style-guide.md", "guides/tone.md"])
        expect(checked.has("guides")).toBe(false)
        expect(toggleLeaves(leaves, checked).size).toBe(0)
    })

    it("shows a partial folder and fills it on the next toggle", () => {
        const leaves = selectableLeaves(nodeAt("guides"), entries)
        const partial = new Set(["guides/tone.md"])
        expect(folderCheckState(leaves, partial)).toBe("indeterminate")
        expect(folderCheckState(leaves, new Set())).toBe(false)
        const full = toggleLeaves(leaves, partial)
        expect(folderCheckState(leaves, full)).toBe(true)
    })
})

describe("possible secret placement", () => {
    const placement = placeSecrets(exportPreviewFixture().possible_secrets, "seo-assistant")

    it("puts the instructions match on the Instructions section", () => {
        expect(placement.instructions.map((s) => s.line)).toEqual([3])
    })

    it("puts a skill file match on the skill row", () => {
        expect(placement.skills.get("article-brief")?.map((s) => s.line)).toEqual([10])
    })

    it("strips the files prefix so a home AGENTS.md matches its tree row, not the instructions", () => {
        expect([...placement.files.keys()]).toEqual(["docs/AGENTS.md"])
        expect(secretFolders(placement.files)).toEqual(new Set(["docs"]))
    })

    it("keeps a path with no row for the top notice", () => {
        expect(placement.other.map((s) => s.path)).toEqual(["mcp.json"])
    })

    it("uses the preview's key, so an edited key does not move a match", () => {
        const moved = placeSecrets(exportPreviewFixture().possible_secrets, "renamed")
        expect(moved.instructions).toEqual([])
        expect(moved.other).toHaveLength(3)
    })
})

describe("the export selection", () => {
    it("starts from the parts included by default and no agent files", () => {
        const choices = initialChoices(exportPreviewFixture())
        expect(exportSelection(choices, exportPreviewFixture())).toEqual({
            include_instructions: true,
            include_skill_names: ["article-brief", "style-check"],
            include_connection_keys: ["article-docs"],
            include_mcp_server_names: ["docs-mcp"],
            include_automation_keys: ["weekly-plan"],
            include_agent_file_paths: [],
        })
    })

    it("drops a connection whose MCP server is not checked", () => {
        const preview = exportPreviewFixture()
        const choices = {...initialChoices(preview), mcpServers: new Set<string>()}
        const selection = exportSelection(choices, preview)
        expect(selection.include_connection_keys).toEqual([])
        expect(selection.include_mcp_server_names).toEqual([])
    })
})

describe("metadata checks", () => {
    const metadata = exportPreviewFixture().metadata

    it("accepts the preview metadata", () => {
        expect(metadataProblems(metadata)).toEqual({})
    })

    it("matches the server's key and version rules and requires every field", () => {
        expect(
            metadataProblems({...metadata, key: "SEO Assistant", version: "-1", description: " "}),
        ).toEqual({key: "keyFormat", version: "versionFormat", description: "required"})
    })
})

describe("the Builder hand-off message", () => {
    it("names the agent and carries the exact tool arguments", () => {
        const preview = exportPreviewFixture()
        const selection = {
            ...exportSelection(initialChoices(preview), preview),
            include_agent_file_paths: ["guides/tone.md"],
        }
        const message = builderExportMessage({
            agent: {id: "agent-1", name: "SEO assistant"},
            metadata: preview.metadata,
            selection,
        })
        expect(message.text).toBe('Prepare "SEO assistant" as a shareable template.')
        expect(message.executionText).toContain("export_agent_package")
        const json = JSON.parse(message.executionText.slice(message.executionText.indexOf("{")))
        expect(json).toEqual({agent: "agent-1", metadata: preview.metadata, selection})
    })
})
