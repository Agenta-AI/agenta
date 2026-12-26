/** The default permission of Agenta tools and of the build kit, and what each preset writes. */
import type {BuildKitUiState} from "@agenta/entities/workflow"
import {describe, expect, it} from "vitest"

import {
    agentaToolsChanges,
    agentaToolsOf,
    agentaToolsPreset,
    withAgentaTool,
} from "../../src/DrillInView/SchemaControls/agentTemplate/agentaTools"
import {
    buildKitChoice,
    buildKitPreset,
    withBuildKitPreset,
    withBuildKitTool,
    type BuildKitTool,
} from "../../src/DrillInView/SchemaControls/agentTemplate/useBuildKit"

const access = {
    rename_session: "write",
    get_current_session: "read",
    suggest_replies: "read",
} as const

describe("Agenta tools", () => {
    it.each(["allow_all", "always_ask", "ask_writes", "deny_all"] as const)(
        "reads back the %s preset that it wrote",
        (preset) => {
            expect(agentaToolsPreset(agentaToolsOf(preset, access), access)).toBe(preset)
        },
    )

    it("adds a tool on Allow or Ask, and takes it out on Off", () => {
        const tools = withAgentaTool({get_current_session: "allow"}, "rename_session", "ask")
        expect(tools).toEqual({get_current_session: "allow", rename_session: "ask"})
        expect(withAgentaTool(tools, "get_current_session", "deny")).toEqual({
            rename_session: "ask",
        })
        expect(agentaToolsOf("deny_all", access)).toEqual({})
    })

    it.each([
        ["allow_all", {rename_session: "allow", get_current_session: "allow"}],
        ["always_ask", {rename_session: "ask", get_current_session: "ask"}],
        ["ask_writes", {rename_session: "ask", get_current_session: "allow"}],
    ] as const)("reads %s whether the on/off tool is on or off", (preset, tools) => {
        expect(agentaToolsPreset({...tools}, access)).toBe(preset)
        expect(agentaToolsPreset({...tools, suggest_replies: "allow"}, access)).toBe(preset)
    })

    it("reads Off only when the on/off tool is off too", () => {
        expect(agentaToolsPreset({}, access)).toBe("deny_all")
        expect(agentaToolsPreset({suggest_replies: "allow"}, access)).toBe("custom")
        expect(agentaToolsPreset({suggest_replies: "ask"}, access)).toBe("custom")
    })

    it("counts the changes from the nearest preset", () => {
        const all = {...access, set_name: "write"} as const
        const tools = agentaToolsOf("always_ask", all)
        expect(agentaToolsChanges(tools, all)).toBe(0)
        expect(agentaToolsChanges({...tools, set_name: "allow"}, all)).toBe(1)
    })
})

describe("build kit", () => {
    const create: BuildKitTool = {key: "create_schedule", name: "Create", readOnly: false}
    const list: BuildKitTool = {key: "list_schedules", name: "List", readOnly: true}
    const tools = [create, list]
    const on: BuildKitUiState = {enabled: true, disabledOps: []}

    it("allows everything by default", () => {
        expect(buildKitPreset(on, tools)).toBe("allow_all")
    })

    it("writes a tool's choice, and reads Custom", () => {
        const asked = withBuildKitTool(on, create.key, "ask")
        expect(asked.permissionOverrides).toEqual({create_schedule: "ask"})
        const off = withBuildKitTool(asked, create.key, "deny")
        expect(off).toMatchObject({disabledOps: ["create_schedule"], permissionOverrides: {}})
        expect(buildKitChoice(off, create)).toBe("deny")
        expect(buildKitPreset(off, tools)).toBe("custom")
    })

    it("a preset drops the choices of single tools; Off keeps them for later", () => {
        const custom = withBuildKitTool(on, list.key, "ask")
        const off = withBuildKitPreset(custom, "deny_all")
        expect(buildKitPreset(off, tools)).toBe("deny_all")
        expect(off.permissionOverrides).toEqual({list_schedules: "ask"})
        const reads = withBuildKitPreset(off, "ask_writes")
        expect(buildKitPreset(reads, tools)).toBe("ask_writes")
        expect(buildKitChoice(reads, create)).toBe("ask")
        expect(buildKitChoice(reads, list)).toBe("allow")
    })
})
