// @vitest-environment jsdom
import {projectIdAtom} from "@agenta/shared/state"
import {QueryClient} from "@tanstack/react-query"
import {cleanup, fireEvent, render, screen, waitFor, within} from "@testing-library/react"
import {createStore, Provider} from "jotai"
import {queryClientAtom} from "jotai-tanstack-query"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

// Radix measures dialogs and checkboxes; jsdom has no ResizeObserver.
const noop = () => undefined
globalThis.ResizeObserver ??= class {
    observe = noop
    unobserve = noop
    disconnect = noop
} as unknown as typeof ResizeObserver

const api = vi.hoisted(() => ({
    preview: vi.fn(),
    exportZip: vi.fn(),
    openBuilder: vi.fn(),
    download: vi.fn(),
    success: vi.fn(),
}))

vi.mock("@agenta/entities/workflow", () => ({
    previewAgentTemplateExport: api.preview,
    exportAgentTemplate: api.exportZip,
    toAgentTemplateExportError: async (error: unknown) => error,
}))
vi.mock(
    "@agenta/entities/drive",
    async () => import("../../../packages/agenta-entities/src/drive/driveTree"),
)
vi.mock("@agenta/shared/utils", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@agenta/shared/utils")>()),
    downloadBlob: api.download,
}))
vi.mock("@agenta/ui/app-message", () => ({message: {success: api.success, error: vi.fn()}}))
vi.mock("@/features/builder/openBuilderWithMessage", () => ({
    useOpenBuilderWithMessage: () => api.openBuilder,
}))
vi.mock("@/features/builder/newBuilderSession", () => ({newBuilderSessionId: () => "chat-1"}))

import {AgentExportModal} from "@/features/agents/AgentExportModal"
import {CONTEXT_LINE_PREFIX} from "@/features/builder/pageContext"

import {exportPreviewFixture} from "./agentExportFixture"

/** A store with the project set and its own query cache, so no test sees another's preview. */
const makeStore = () => {
    const store = createStore()
    store.set(queryClientAtom, new QueryClient())
    store.set(projectIdAtom, "project-1")
    return store
}

const request = {agentId: "agent-1", name: "SEO assistant", base: "/w/w1/p/p1"}
let onClose: ReturnType<typeof vi.fn<() => void>>

const renderModal = async () => {
    const store = makeStore()
    onClose = vi.fn<() => void>()
    render(
        <Provider store={store}>
            <AgentExportModal request={request} onClose={onClose} />
        </Provider>,
    )
    return screen.findByRole("textbox", {name: "Key"})
}

const checkbox = (name: string) => screen.getByRole("checkbox", {name})
const click = (element: Element) => fireEvent.click(element)
const exportButton = () => screen.getByRole("button", {name: "Export (.zip)"})
const sentRequest = () => api.exportZip.mock.calls[0][1]

beforeEach(() => {
    api.preview.mockReset().mockResolvedValue(exportPreviewFixture())
    api.exportZip.mockReset().mockResolvedValue({
        blob: new Blob(["PK"]),
        filename: "seo-kit-2.0.0.zip",
        key: "seo-kit",
        version: "2.0.0",
        digest: "sha256:abc",
    })
    api.openBuilder.mockReset().mockResolvedValue(true)
    api.download.mockReset()
    api.success.mockReset()
})
afterEach(cleanup)

describe("AgentExportModal", () => {
    it("loads the preview for the agent behind a skeleton", async () => {
        const store = makeStore()
        render(
            <Provider store={store}>
                <AgentExportModal request={request} onClose={vi.fn()} />
            </Provider>,
        )
        expect(screen.getByTestId("export-skeleton")).toBeTruthy()
        expect(await screen.findByRole("textbox", {name: "Key"})).toBeTruthy()
        expect(api.preview).toHaveBeenCalledWith("project-1", "agent-1")
        expect(screen.getByText("Export SEO assistant")).toBeTruthy()
    })

    it("shows a failed preview with a retry that reads it again", async () => {
        api.preview.mockReset().mockRejectedValueOnce(new Error("Agent not found."))
        api.preview.mockResolvedValueOnce(exportPreviewFixture())
        const store = makeStore()
        render(
            <Provider store={store}>
                <AgentExportModal request={request} onClose={vi.fn()} />
            </Provider>,
        )
        const error = await screen.findByTestId("export-load-error")
        expect(within(error).getByText("Agent not found.")).toBeTruthy()
        click(within(error).getByRole("button", {name: "Retry"}))
        expect(await screen.findByRole("textbox", {name: "Key"})).toBeTruthy()
        expect(api.preview).toHaveBeenCalledTimes(2)
    })

    it("exports the edited metadata and the checked leaf files, then downloads the zip", async () => {
        await renderModal()
        fireEvent.change(screen.getByRole("textbox", {name: "Key"}), {target: {value: "seo-kit"}})
        fireEvent.change(screen.getByRole("textbox", {name: "Name"}), {target: {value: "SEO kit"}})
        fireEvent.change(screen.getByRole("textbox", {name: "Version"}), {target: {value: "2.0.0"}})
        fireEvent.change(screen.getByRole("textbox", {name: "Description"}), {
            target: {value: "Plans articles."},
        })
        // Nothing is checked by default.
        expect(checkbox("guides/tone.md").getAttribute("aria-checked")).toBe("false")
        click(checkbox("guides"))
        click(exportButton())

        await waitFor(() => expect(api.exportZip).toHaveBeenCalledOnce())
        expect(api.exportZip).toHaveBeenCalledWith("project-1", {
            agent_id: "agent-1",
            metadata: {
                key: "seo-kit",
                name: "SEO kit",
                version: "2.0.0",
                description: "Plans articles.",
            },
            selection: {
                include_instructions: true,
                include_skill_names: ["article-brief", "style-check"],
                include_connection_keys: ["article-docs"],
                include_mcp_server_names: ["docs-mcp"],
                include_automation_keys: ["weekly-plan"],
                include_agent_file_paths: ["guides/style-guide.md", "guides/tone.md"],
            },
        })
        await waitFor(() =>
            expect(api.download).toHaveBeenCalledWith(
                [expect.any(Blob)],
                "seo-kit-2.0.0.zip",
                "application/zip",
            ),
        )
        expect(onClose).toHaveBeenCalledOnce()
    })

    it("shows a folder as partial when only some of its files are checked", async () => {
        await renderModal()
        click(checkbox("guides"))
        expect(checkbox("guides").getAttribute("aria-checked")).toBe("true")
        click(checkbox("guides/tone.md"))
        expect(checkbox("guides").getAttribute("aria-checked")).toBe("mixed")
        click(checkbox("guides"))
        expect(checkbox("guides/tone.md").getAttribute("aria-checked")).toBe("true")
        expect(screen.getByTestId("export-files-total").textContent).toContain("2 files")
    })

    it("disables rows that cannot be exported and says why", async () => {
        await renderModal()
        expect(checkbox("reports/q1.pdf").hasAttribute("disabled")).toBe(true)
        expect(checkbox("guides/logo.png").hasAttribute("disabled")).toBe(true)
        expect(checkbox(".tools").hasAttribute("disabled")).toBe(true)
        expect(screen.getByText("Larger than the 1 MiB per-file limit.")).toBeTruthy()
        expect(screen.getByText("Internal tools folder.")).toBeTruthy()
        click(checkbox("guides"))
        click(exportButton())
        await waitFor(() => expect(api.exportZip).toHaveBeenCalledOnce())
        expect(sentRequest().selection.include_agent_file_paths).not.toContain("guides/logo.png")
    })

    it("places each possible secret by its package path and still allows export", async () => {
        await renderModal()
        const instructions = screen.getByTestId("export-instructions").parentElement!
        expect(within(instructions).getByText(/Line 3: Looks like an OpenAI API key/)).toBeTruthy()
        const skill = screen.getByText("article-brief").closest("li")!
        expect(within(skill).getByText(/Line 10: Looks like a GitHub token/)).toBeTruthy()
        // The home file named AGENTS.md gets its own match, not the instructions' one.
        const file = checkbox("docs/AGENTS.md").closest("li")!
        expect(within(file).getByText(/Line 1: Looks like a Slack token/)).toBeTruthy()
        expect(within(file).queryByText(/OpenAI/)).toBeNull()
        const notice = screen.getByTestId("export-secrets-notice")
        expect(within(notice).getByText("4 possible secrets found")).toBeTruthy()
        expect(within(notice).getByText(/mcp\.json, line 4/)).toBeTruthy()
        expect(exportButton().hasAttribute("disabled")).toBe(false)
    })

    it("shows the scan note when the scan is incomplete", async () => {
        await renderModal()
        const note = screen.getByTestId("export-scan-incomplete")
        expect(
            within(note).getByText(
                "Some agent files were not scanned because the preview read limit was reached.",
            ),
        ).toBeTruthy()
    })

    it("falls back to its own scan sentence when the server sends no note", async () => {
        api.preview
            .mockReset()
            .mockResolvedValue({...exportPreviewFixture(), possible_secrets_note: ""})
        await renderModal()
        const note = screen.getByTestId("export-scan-incomplete")
        expect(
            within(note).getByText(
                "Some agent files were not checked because the preview limit was reached.",
            ),
        ).toBeTruthy()
    })

    it("keeps the modal open with the server's sentence on a 422", async () => {
        api.exportZip.mockReset().mockRejectedValue(
            Object.assign(new Error("Agent file 'guides' is a folder; select files only."), {
                status: 422,
                code: "template_export_invalid",
            }),
        )
        await renderModal()
        click(exportButton())
        const error = await screen.findByTestId("export-action-error")
        expect(
            within(error).getByText("Agent file 'guides' is a folder; select files only."),
        ).toBeTruthy()
        expect(onClose).not.toHaveBeenCalled()
        expect(api.download).not.toHaveBeenCalled()
        expect(exportButton().hasAttribute("disabled")).toBe(false)
    })

    it("does not send metadata the server would refuse", async () => {
        await renderModal()
        fireEvent.change(screen.getByRole("textbox", {name: "Key"}), {target: {value: "SEO Kit"}})
        click(exportButton())
        expect(
            await screen.findByText("Use lowercase letters, numbers and single dashes."),
        ).toBeTruthy()
        expect(api.exportZip).not.toHaveBeenCalled()
    })

    it("drops a connection while its MCP server is unchecked", async () => {
        await renderModal()
        click(screen.getByText("docs-mcp"))
        expect(
            screen.getByText("Check the MCP server docs-mcp to include this connection."),
        ).toBeTruthy()
        click(exportButton())
        await waitFor(() => expect(api.exportZip).toHaveBeenCalledOnce())
        expect(sentRequest().selection.include_connection_keys).toEqual([])
        expect(sentRequest().selection.include_mcp_server_names).toEqual([])
    })

    it("hands the same choices to the Builder, which calls export_agent_package", async () => {
        await renderModal()
        click(checkbox("guides/tone.md"))
        click(screen.getByRole("button", {name: "Prepare as template with Builder"}))

        await waitFor(() => expect(api.openBuilder).toHaveBeenCalledOnce())
        const [message] = api.openBuilder.mock.calls[0]
        expect(message.chatId).toBe("chat-1")
        expect(message.agent).toEqual({id: "agent-1"})
        expect(message.text).toBe('Prepare "SEO assistant" as a shareable template.')
        expect(message.executionText.startsWith(CONTEXT_LINE_PREFIX)).toBe(true)
        expect(message.executionText).toContain("export_agent_package")
        expect(message.executionText).toContain(
            '"include_agent_file_paths": [\n      "guides/tone.md"\n    ]',
        )
        expect(api.exportZip).not.toHaveBeenCalled()
        await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    })
})
