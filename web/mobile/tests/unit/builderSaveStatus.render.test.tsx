// @vitest-environment jsdom
/**
 * The pane bar and the builder's chat header say when a save of the configuration failed (a tool
 * grant, for example), and the button retries the save.
 *
 * The workflow molecule, the draft, the commit and auto-save are the real ones. Only the commit
 * request (`axios.post`) is replaced: the first one fails, the retry lands.
 */
import {act} from "react"

import {workflowMolecule} from "@agenta/entities/workflow"
import {flushAgentAutoCommitAtom} from "@agenta/playground/agent-auto-commit"
import {axios, getHostQueryClient} from "@agenta/shared/api"
import {projectIdAtom, sessionAtom} from "@agenta/shared/state"
import {PaneSaveIndicator} from "@agenta/ui/pane"
import {getDefaultStore} from "jotai"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

import {useConfigSaveStatus} from "@/features/agent-layout/useConfigSaveStatus"
;(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT: boolean}).IS_REACT_ACT_ENVIRONMENT =
    true

const PROJECT = "project-1"
const REVISION = "builder-rev-1"

const parameters = (startSession: "allow" | "ask") => ({
    agent: {
        harness: {kind: "pi_core"},
        tools: [{type: "agenta_tools", tools: {start_session: startSession}}],
    },
})

let container: HTMLDivElement
let root: Root
let post: ReturnType<typeof vi.spyOn>

const commitCalls = () =>
    post.mock.calls.filter(([url]: unknown[]) =>
        String(url).endsWith("/workflows/revisions/commit"),
    )

beforeEach(() => {
    const store = getDefaultStore()
    store.set(projectIdAtom, PROJECT)
    store.set(sessionAtom, true)
    getHostQueryClient().setQueryData(["workflows", "revision", REVISION, PROJECT], {
        id: REVISION,
        workflow_id: "wf-builder",
        workflow_variant_id: "variant-builder",
        version: 2,
        flags: {is_agent: true, is_static: true},
        data: {uri: "agenta:builtin:agent:v0", parameters: parameters("ask")},
    })
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
})

afterEach(() => {
    act(() => root.unmount())
    container.remove()
    post.mockRestore()
})

const SaveStatus = () => <PaneSaveIndicator status={useConfigSaveStatus([REVISION])} />

describe("the save status of a configuration", () => {
    it("shows a failed save, and its retry saves and clears it", async () => {
        let fail = true
        post = vi.spyOn(axios, "post").mockImplementation(async (url: string, body: unknown) => {
            if (!url.endsWith("/workflows/revisions/commit")) return {data: {}}
            if (fail) throw new Error("Network Error")
            const sent = (body as {workflow_revision: Record<string, unknown>}).workflow_revision
            return {data: {count: 1, workflow_revision: {...sent, id: "builder-rev-2"}}}
        })
        const store = getDefaultStore()
        act(() => root.render(<SaveStatus />))
        expect(container.textContent).toBe("")

        // A grant: the draft changes and is saved at once, and that save fails.
        store.set(workflowMolecule.actions.updateConfiguration, REVISION, parameters("allow"))
        await act(() => store.set(flushAgentAutoCommitAtom, {revisionId: REVISION}))
        expect(commitCalls()).toHaveLength(1)
        expect(container.textContent).toContain("Not saved")

        fail = false
        const retry = container.querySelector<HTMLButtonElement>('button[aria-label^="Not saved"]')
        expect(retry?.getAttribute("aria-label")).toContain("Try again")
        await act(async () => {
            retry!.click()
            for (let tick = 0; tick < 50 && commitCalls().length < 2; tick++) {
                await Promise.resolve()
            }
        })
        expect(commitCalls()).toHaveLength(2)
        const sent = commitCalls()[1][1] as {
            workflow_revision: {data: {parameters: ReturnType<typeof parameters>}}
        }
        expect(sent.workflow_revision.data.parameters.agent.tools[0].tools).toEqual({
            start_session: "allow",
        })
        await act(async () => {
            await Promise.resolve()
        })
        expect(container.textContent).not.toContain("Not saved")
    })
})
