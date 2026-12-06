/**
 * `useAlwaysAllowTool` — who gets the approval card's checkbox, and what a grant does next.
 *
 * Two rules of spec `agent-approval-rules` live here and nowhere else: a viewer without edit rights
 * on the agent gets no checkbox (their write could never be saved), and a grant is saved at once
 * rather than after the auto-save pause, so the next session and every trigger use it.
 *
 * The workflow molecule, the draft, the commit and auto-save are the real ones. Only the HTTP
 * boundary is replaced: the permission check (`fetch`, under the Fern client) and the commit
 * request (`axios.post`). So "saves at once" here means the commit request left, with the new
 * configuration in it, before any timer ran.
 */
import {act, renderHook, waitFor} from "@testing-library/react"
import {getDefaultStore} from "jotai"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

const access = vi.hoisted(() => ({canEdit: true}))

// The permission check is a Fern call: answer it at `fetch`, and let no other request out.
vi.stubGlobal("fetch", async (url: unknown) => {
    const allowed = String(url).includes("/access/permissions/check") && access.canEdit
    return new Response("{}", {
        status: allowed ? 200 : 403,
        headers: {"content-type": "application/json"},
    })
})

import {projectPermissionQueryKey} from "@agenta/entities/access"
import {axios, getHostQueryClient} from "@agenta/shared/api"
import {
    agentAutoCommitErrorAtomFamily,
    agentAutoCommitStatusAtomFamily,
} from "@agenta/playground/agent-auto-commit"
import {projectIdAtom, sessionAtom} from "@agenta/shared/state"

import {useAlwaysAllowTool} from "../../../src/hooks/useAlwaysAllowTool"

const PROJECT = "project-1"
let seq = 0

/** A committed agent revision, in the detail cache the molecule reads. */
const seedRevision = (
    tools: Record<string, "allow" | "ask">,
    {isStatic = false, mcps = [] as unknown[]} = {},
) => {
    const id = `rev-${++seq}`
    getHostQueryClient().setQueryData(["workflows", "revision", id, PROJECT], {
        id,
        workflow_id: "wf-1",
        workflow_variant_id: "variant-1",
        version: 3,
        flags: {is_agent: true, is_static: isStatic},
        data: {
            uri: "agenta:builtin:agent:v0",
            parameters: {
                agent: {
                    harness: {kind: "pi_core", permissions: {allow: []}},
                    tools: [{type: "agenta_tools", tools}],
                    mcps,
                },
            },
        },
    })
    return id
}

/** The `agenta_tools` map the commit request sent. */
const sentAgentaTools = (call: unknown[]) => {
    const body = call[1] as {
        workflow_revision: {data: {parameters: {agent: {tools: {tools?: unknown}[]}}}}
    }
    return body.workflow_revision.data.parameters.agent.tools[0].tools
}

const EDIT_KEY = projectPermissionQueryKey(PROJECT, "edit_workflows")

/** The commit requests sent so far; other requests of the app do not count. */
const commitCalls = () =>
    post.mock.calls.filter(([url]) => String(url).endsWith("/workflows/revisions/commit"))

const mount = (revisionId: string) => renderHook(() => useAlwaysAllowTool(revisionId)).result

let post: ReturnType<typeof vi.spyOn>

beforeEach(async () => {
    access.canEdit = true
    // A test that turned the right off leaves a "no" in the cache; ask again.
    await getHostQueryClient().invalidateQueries({queryKey: EDIT_KEY})
    const store = getDefaultStore()
    store.set(projectIdAtom, PROJECT)
    store.set(sessionAtom, true)
    // No request leaves the test; a case that needs the commit to land answers it itself.
    post = vi.spyOn(axios, "post").mockRejectedValue(new Error("offline"))
})

afterEach(() => {
    post.mockRestore()
})

describe("who gets the checkbox", () => {
    it("a viewer with edit rights: an Agenta tool is eligible on every harness name", async () => {
        const result = mount(seedRevision({start_session: "ask", commit_revision: "ask"}))
        await waitFor(() =>
            expect(result.current.infoFor({toolName: "start_session"}).eligible).toBe(true),
        )
        for (const toolName of [
            "mcp__agenta-tools__start_session",
            "mcp.agenta-tools.start_session",
            // A tool that always asked before.
            "commit_revision",
        ]) {
            expect(result.current.infoFor({toolName}), toolName).toEqual({
                eligible: true,
                alreadyAllowed: false,
            })
        }
        // A client tool asks for input, not for approval.
        expect(result.current.infoFor({toolName: "request_input"}).eligible).toBe(false)
    })

    it("a viewer without edit rights: nothing is eligible, and a grant writes nothing", async () => {
        access.canEdit = false
        const revisionId = seedRevision({start_session: "ask"})
        const result = mount(revisionId)
        // The permission is asked again, and the "no" answer has landed.
        await act(() => getHostQueryClient().refetchQueries({queryKey: EDIT_KEY}))
        await waitFor(() => expect(getHostQueryClient().getQueryData(EDIT_KEY)).toBe(false))
        await waitFor(() =>
            expect(result.current.infoFor({toolName: "start_session"}).eligible).toBe(false),
        )
        expect(result.current.infoFor({toolName: "bash"}).eligible).toBe(false)
        act(() => {
            expect(result.current.grantMany([{toolName: "start_session"}])).toEqual([])
        })
        expect(commitCalls()).toEqual([])
    })
})

describe("a static agent (the builder)", () => {
    // Its save keeps only the catalog's editable fields, and `harness.permissions` is not one: the
    // box would look saved while the tool keeps asking.
    it("a harness tool gets no checkbox, and a grant writes nothing", async () => {
        const result = mount(seedRevision({start_session: "ask"}, {isStatic: true}))
        await waitFor(() =>
            expect(result.current.infoFor({toolName: "start_session"}).eligible).toBe(true),
        )
        expect(result.current.infoFor({toolName: "bash"}).eligible).toBe(false)
        act(() => {
            expect(result.current.grantMany([{toolName: "bash"}])).toEqual([])
        })
        expect(commitCalls()).toEqual([])
    })

    it("an Agenta tool keeps its checkbox on Pi and Claude names", async () => {
        const result = mount(
            seedRevision({create_agent_schedule: "ask", update_schedule: "ask"}, {isStatic: true}),
        )
        await waitFor(() =>
            expect(result.current.infoFor({toolName: "update_schedule"}).eligible).toBe(true),
        )
        for (const toolName of [
            "create_agent_schedule",
            "mcp__agenta-tools__create_agent_schedule",
        ]) {
            expect(result.current.infoFor({toolName}), toolName).toEqual({
                eligible: true,
                alreadyAllowed: false,
            })
        }
    })

    it("a project MCP server's tool gets no checkbox: the builder takes only ask or deny", async () => {
        const mcps = [{name: "files", policy: {permission: "ask", tools: {mode: "all"}}}]
        const builder = mount(seedRevision({start_session: "ask"}, {isStatic: true, mcps}))
        const agent = mount(seedRevision({start_session: "ask"}, {mcps}))
        const gate = {toolName: "mcp__files__read", mcpTool: {server: "files", toolName: "read"}}
        await waitFor(() => expect(agent.current.infoFor(gate).eligible).toBe(true))
        expect(builder.current.infoFor(gate).eligible).toBe(false)
    })

    it("any other agent: a harness tool keeps its checkbox", async () => {
        const result = mount(seedRevision({start_session: "ask"}))
        await waitFor(() => expect(result.current.infoFor({toolName: "bash"}).eligible).toBe(true))
    })
})

describe("a grant", () => {
    it("sends the commit at once, with start_session allowed in agenta_tools", async () => {
        post.mockImplementation(async (url: string, body: unknown) =>
            url.endsWith("/workflows/revisions/commit")
                ? {
                      data: {
                          count: 1,
                          workflow_revision: {
                              ...(body as {workflow_revision: Record<string, unknown>})
                                  .workflow_revision,
                              id: "rev-new",
                          },
                      },
                  }
                : {data: {}},
        )
        const revisionId = seedRevision({start_session: "ask", commit_revision: "ask"})
        const result = mount(revisionId)
        await waitFor(() =>
            expect(result.current.infoFor({toolName: "start_session"}).eligible).toBe(true),
        )

        vi.useFakeTimers()
        try {
            act(() => {
                result.current.grantMany([{toolName: "mcp__agenta-tools__start_session"}])
            })
            // Only promises settle here, no timer runs (the auto-save pause is 1.5 s): the
            // request left because the grant flushed auto-save.
            for (let tick = 0; tick < 50 && commitCalls().length === 0; tick++) {
                await act(async () => {
                    await Promise.resolve()
                })
            }
            expect(commitCalls()).toHaveLength(1)
        } finally {
            vi.useRealTimers()
        }
        expect(sentAgentaTools(commitCalls()[0])).toEqual({
            start_session: "allow",
            commit_revision: "ask",
        })
    })

    it("a failed save shows as an error and keeps the grant in the draft", async () => {
        post.mockImplementation(async (url: string) => {
            if (url.endsWith("/workflows/revisions/commit")) throw new Error("Network Error")
            return {data: {}}
        })
        const revisionId = seedRevision({start_session: "ask"})
        const result = mount(revisionId)
        await waitFor(() =>
            expect(result.current.infoFor({toolName: "start_session"}).eligible).toBe(true),
        )

        act(() => {
            result.current.grantMany([{toolName: "start_session"}])
        })
        const store = getDefaultStore()
        await waitFor(() =>
            expect(store.get(agentAutoCommitStatusAtomFamily(revisionId))).toBe("error"),
        )
        expect(commitCalls()).toHaveLength(1)
        expect(store.get(agentAutoCommitErrorAtomFamily(revisionId))).toBeTruthy()
        // The grant is not lost: the draft still holds it, so a retry saves it.
        expect(result.current.infoFor({toolName: "start_session"}).alreadyAllowed).toBe(true)
    })
})
