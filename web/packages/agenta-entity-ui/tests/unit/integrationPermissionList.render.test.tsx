/** The permission list (F02 f6): the Custom count, 25 rows then "Show N more", a red Deny. */
import {act, createElement} from "react"

import {createRoot} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

import {BUILDER_CONFIG_SCOPE} from "../../src/DrillInView/SchemaControls/agentTemplate/agentConfigScope"
import {PermissionDrawerBody} from "../../src/DrillInView/SchemaControls/agentTemplate/IntegrationPermissionList"
import {AgentEditorContext} from "../../src/DrillInView/SchemaControls/agentTemplate/useAgentConfigWriter"
import type {
    GatewayConnectionPermissions,
    GatewayPermission,
} from "../../src/DrillInView/SchemaControls/toolUtils"

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>

beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
    Element.prototype.scrollIntoView = vi.fn()
    globalThis.localStorage?.clear()
    host = document.createElement("div")
    document.body.appendChild(host)
    root = createRoot(host)
})

afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
})

const writeTools = (count: number) =>
    Array.from({length: count}, (_, i) => ({
        key: `write_${i}`,
        name: `Write ${i}`,
        readOnly: false,
    }))

const render = async (
    permissions: GatewayConnectionPermissions,
    toolCount = 3,
    allowedPermissions?: GatewayPermission[],
) => {
    const body = createElement(PermissionDrawerBody, {
        catalog: {status: "ready", complete: true, tools: writeTools(toolCount)},
        catalogKey: "zendesk",
        emptyLabel: "No tools listed.",
        permissions,
        onChangePermissions: () => undefined,
        onChangeToolPermission: () => undefined,
    })
    await act(async () => {
        root.render(
            allowedPermissions
                ? createElement(
                      AgentEditorContext.Provider,
                      {
                          value: {
                              revisionId: "rev-1",
                              readOnly: false,
                              scope: {...BUILDER_CONFIG_SCOPE, allowedPermissions},
                          },
                      },
                      body,
                  )
                : body,
        )
    })
}

/** Open a Radix select the way the keyboard does; the names of its options that can be picked. */
const pickable = async (trigger: Element | null) => {
    expect(trigger).toBeTruthy()
    await act(async () =>
        trigger!.dispatchEvent(new KeyboardEvent("keydown", {key: "ArrowDown", bubbles: true})),
    )
    return [...document.querySelectorAll('[role="option"]')]
        .filter((node) => node.getAttribute("aria-disabled") !== "true")
        .map((node) => node.textContent ?? "")
}

const rows = () => host.querySelectorAll('[aria-label^="Permission for"]').length

describe("integration permission list", () => {
    it("reads one per-tool rule as Custom with its count", async () => {
        await render({default: "allow_reads", tools: {write_1: "allow"}})
        const trigger = host.querySelector('[aria-label="Default permission"]')
        expect(trigger?.textContent).toContain("Custom · 1 override")
    })

    it("lists 25 tools of a group of 40, then the rest after Show 15 more", async () => {
        await render({default: "allow", tools: {}}, 40)
        expect(rows()).toBe(25)
        const more = Array.from(host.querySelectorAll("button")).find((b) =>
            b.textContent?.includes("15 more"),
        )
        expect(more).toBeDefined()
        await act(async () => more!.click())
        expect(rows()).toBe(40)
    })

    it("offers only the allowed presets when the container limits permissions", async () => {
        await render({default: "ask", tools: {}}, 3, ["ask", "deny"])
        const menu = await pickable(host.querySelector('[aria-label="Default permission"]'))
        expect(menu).toHaveLength(2)
        expect(menu.some((label) => label.startsWith("Always ask"))).toBe(true)
        expect(menu.some((label) => label.startsWith("Deny all"))).toBe(true)
    })

    it("offers only the allowed values on a tool row, and every value without a limit", async () => {
        await render({default: "ask", tools: {}}, 3, ["ask", "deny"])
        const limited = await pickable(host.querySelector('[aria-label^="Permission for"]'))
        expect(limited).toHaveLength(2)

        await act(async () => root.unmount())
        root = createRoot(host)
        await render({default: "ask", tools: {}}, 3)
        const open = await pickable(host.querySelector('[aria-label^="Permission for"]'))
        expect(open.length).toBeGreaterThan(2)
    })
})
