import {beforeEach, describe, expect, it, vi} from "vitest"

const {previewMock, axiosPostMock} = vi.hoisted(() => ({
    previewMock: vi.fn(),
    axiosPostMock: vi.fn(),
}))

vi.mock("@agenta/sdk/resources", () => ({
    getWorkflowsClient: () => ({previewAgentTemplateExport: previewMock}),
}))

vi.mock("@agenta/shared/api", () => ({
    axios: {post: axiosPostMock},
    getAgentaApiUrl: () => "https://agenta.test/api",
}))

import {
    AgentTemplateExportError,
    exportAgentTemplate,
    previewAgentTemplateExport,
} from "../../src/workflow/api/agentTemplates"

const minimalPreview = {
    metadata: {key: "seo", name: "SEO", version: "1.0.0", description: "Plans articles."},
    contents: {instructions: {content: "Be brief.", size: 9}},
    content_digest: "sha256:content",
    limits: {max_files: 256, max_file_bytes: 1, max_total_bytes: 2, max_archive_bytes: 3},
}

const request = {
    agent_id: "agent-1",
    metadata: minimalPreview.metadata,
    selection: {
        include_instructions: true,
        include_skill_names: [],
        include_connection_keys: [],
        include_mcp_server_names: [],
        include_automation_keys: [],
        include_agent_file_paths: ["guides/tone.md"],
    },
    pin: {
        content_digest: "sha256:content",
        agent_file_digests: {"guides/tone.md": "sha256:tone"},
    },
}

describe("previewAgentTemplateExport", () => {
    beforeEach(() => {
        previewMock.mockReset()
    })

    it("asks the generated client for the agent's preview and fills the left-out lists", async () => {
        previewMock.mockResolvedValue(minimalPreview)

        const preview = await previewAgentTemplateExport("project-1", "agent-1")

        expect(previewMock).toHaveBeenCalledWith(
            {agent_id: "agent-1"},
            {queryParams: {project_id: "project-1"}, maxRetries: 0},
        )
        expect(preview.contents.agent_files).toEqual([])
        expect(preview.contents.skills).toEqual([])
        expect(preview.possible_secrets).toEqual([])
        expect(preview.is_scan_incomplete).toBe(false)
        expect(preview.possible_secrets_note).toBeNull()
        expect(preview.contents.instructions.is_included_by_default).toBe(true)
    })

    it("keeps connection permissions and automation inputs", async () => {
        previewMock.mockResolvedValue({
            ...minimalPreview,
            contents: {
                ...minimalPreview.contents,
                connections: [
                    {
                        key: "docs",
                        required: true,
                        purpose: "Reads docs.",
                        options: [{kind: "mcp", server: "docs-mcp"}],
                        permissions: {default: "ask", tools: {search: "allow"}},
                    },
                ],
                automations: [
                    {
                        key: "weekly",
                        name: "Weekly",
                        required: false,
                        trigger_type: "schedule",
                        summary: "Mondays",
                        inputs_fields: {topic: {type: "string"}},
                    },
                ],
            },
        })

        const preview = await previewAgentTemplateExport("project-1", "agent-1")

        expect(preview.contents.connections[0].permissions).toEqual({
            default: "ask",
            tools: {search: "allow"},
        })
        expect(preview.contents.automations[0].inputs_fields).toEqual({topic: {type: "string"}})
    })

    it("refuses an MCP server with a transport templates cannot hold", async () => {
        previewMock.mockResolvedValue({
            ...minimalPreview,
            contents: {
                ...minimalPreview.contents,
                mcp_servers: [{name: "docs", url: "https://docs.example.com", transport: "sse"}],
            },
        })
        await expect(previewAgentTemplateExport("project-1", "agent-1")).rejects.toBeInstanceOf(
            AgentTemplateExportError,
        )
    })

    it("accepts a left-out tool", async () => {
        previewMock.mockResolvedValue({
            ...minimalPreview,
            excluded: [
                {kind: "tool", name: "browser", reason: "Platform tools stay with the project."},
            ],
        })

        const preview = await previewAgentTemplateExport("project-1", "agent-1")

        expect(preview.excluded).toEqual([
            {kind: "tool", name: "browser", reason: "Platform tools stay with the project."},
        ])
    })

    it("turns a Fern error into a structured export error", async () => {
        previewMock.mockRejectedValue(
            Object.assign(new Error("Status 404"), {
                statusCode: 404,
                body: {detail: "Not found"},
            }),
        )

        const error = await previewAgentTemplateExport("project-1", "agent-1").catch((e) => e)

        expect(error).toBeInstanceOf(AgentTemplateExportError)
        expect(error.status).toBe(404)
        expect(error.message).toBe("Not found")
    })

    it("refuses a response of the wrong shape", async () => {
        previewMock.mockResolvedValue({metadata: {}})
        await expect(previewAgentTemplateExport("project-1", "agent-1")).rejects.toBeInstanceOf(
            AgentTemplateExportError,
        )
    })
})

describe("exportAgentTemplate", () => {
    beforeEach(() => {
        axiosPostMock.mockReset()
    })

    it("posts the selection and reads the zip, its file name and the template headers", async () => {
        const zip = new Blob(["PK"], {type: "application/zip"})
        axiosPostMock.mockResolvedValue({
            data: zip,
            headers: {
                "content-disposition": 'attachment; filename="seo-2.0.0.zip"',
                "x-template-key": "seo",
                "x-template-version": "2.0.0",
                "x-template-digest": "sha256:abc",
            },
        })

        const archive = await exportAgentTemplate("project-1", request)

        expect(axiosPostMock).toHaveBeenCalledWith(
            "https://agenta.test/api/agent-templates/export",
            request,
            {params: {project_id: "project-1"}, responseType: "blob"},
        )
        expect(archive).toEqual({
            blob: zip,
            filename: "seo-2.0.0.zip",
            key: "seo",
            version: "2.0.0",
            digest: "sha256:abc",
        })
    })

    it("reads an unquoted Content-Disposition file name", async () => {
        axiosPostMock.mockResolvedValue({
            data: new Blob(["PK"]),
            headers: {"content-disposition": "attachment; filename=seo-3.zip"},
        })

        expect((await exportAgentTemplate("project-1", request)).filename).toBe("seo-3.zip")
    })

    it("names the file <key>-<version>.zip when the headers are not readable", async () => {
        axiosPostMock.mockResolvedValue({data: new Blob(["PK"]), headers: {}})

        const archive = await exportAgentTemplate("project-1", request)

        expect(archive.filename).toBe("seo-1.0.0.zip")
        expect(archive.digest).toBeNull()
    })

    it("reads a 422 blob body into the server's code and sentence", async () => {
        const body = {
            code: "template_export_invalid",
            message: "Agent file 'guides' is a folder; select files only.",
            details: {path: "guides"},
        }
        axiosPostMock.mockRejectedValue({
            response: {status: 422, data: new Blob([JSON.stringify(body)])},
        })

        const error = await exportAgentTemplate("project-1", request).catch((e) => e)

        expect(error).toBeInstanceOf(AgentTemplateExportError)
        expect(error.status).toBe(422)
        expect(error.code).toBe("template_export_invalid")
        expect(error.message).toBe(body.message)
        expect(error.details).toEqual({path: "guides"})
        expect(error.serverMessage).toBe(body.message)
    })

    it("keeps no server sentence when the refusal body has none", async () => {
        axiosPostMock.mockRejectedValue(
            Object.assign(new Error("Request failed: Traceback (most recent call last)"), {
                response: {
                    status: 422,
                    data: new Blob([JSON.stringify({code: "template_export_invalid"})]),
                },
            }),
        )

        const error = await exportAgentTemplate("project-1", request).catch((e) => e)

        expect(error.code).toBe("template_export_invalid")
        expect(error.serverMessage).toBeNull()
    })

    it("joins FastAPI validation messages", async () => {
        axiosPostMock.mockRejectedValue({
            response: {
                status: 422,
                data: new Blob([JSON.stringify({detail: [{msg: "String should match pattern"}]})]),
            },
        })

        const error = await exportAgentTemplate("project-1", request).catch((e) => e)

        expect(error.message).toBe("String should match pattern")
        expect(error.code).toBeNull()
    })
})
