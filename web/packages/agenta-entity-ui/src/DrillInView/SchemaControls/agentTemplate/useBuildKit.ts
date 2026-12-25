/** The playground's build kit: its tools, its state in this browser, and the preset it adds up to. */
import {useEffect, useMemo} from "react"

import {
    buildKitDefaultPermission,
    migrateBuildKitStateAtom,
    workflowAgentTemplateOverlayAtomFamily,
    workflowBuildKitScopeAtomFamily,
    workflowBuildKitUiStateAtomFamily,
    type BuildKitUiState,
} from "@agenta/entities/workflow"
import {useAtom, useAtomValue, useSetAtom} from "jotai"

import {describeBuildKitEmbed, describeBuildKitPlatformTool} from "./buildKitDescriptors"
import {asObj, staticEmbedSlug} from "./itemDescriptors"
import type {PickedPreset, ToolChoice, ToolPreset} from "./toolPresets"

/** A tool of the platform, which takes a permission. */
export interface BuildKitTool {
    key: string
    name: string
    description?: string
    readOnly: boolean
}

/** A skill or a tool that comes along while the kit is on. */
export interface BuildKitEmbed {
    key: string
    name: string
    description?: string
}

const embedOf = (entry: Record<string, unknown>, fallbackKey: string): BuildKitEmbed => {
    const slug = staticEmbedSlug(entry)
    const refs = asObj(asObj(entry["@ag.embed"])?.["@ag.references"])
    const name = entry.name ?? asObj(refs?.workflow)?.name ?? asObj(refs?.workflow_revision)?.name
    const text = describeBuildKitEmbed(slug, typeof name === "string" ? name : undefined)
    return {key: slug ?? fallbackKey, name: text.name, description: text.description}
}

export const buildKitChoice = (state: BuildKitUiState, tool: BuildKitTool): ToolChoice =>
    state.disabledOps.includes(tool.key)
        ? "deny"
        : (state.permissionOverrides?.[tool.key] ?? buildKitDefaultPermission(state, tool.readOnly))

export const buildKitOverrides = (state: BuildKitUiState, tools: readonly BuildKitTool[]) =>
    tools.filter(
        (tool) => buildKitChoice(state, tool) !== buildKitDefaultPermission(state, tool.readOnly),
    ).length

export const buildKitPreset = (
    state: BuildKitUiState,
    tools: readonly BuildKitTool[],
): ToolPreset => {
    if (!state.enabled) return "deny_all"
    if (buildKitOverrides(state, tools)) return "custom"
    switch (state.permissionDefault) {
        case "ask":
            return "always_ask"
        case "allow_reads":
            return "ask_writes"
        case "allow":
        case undefined:
            return "allow_all"
    }
}

const DEFAULT_OF = {
    always_ask: "ask",
    ask_writes: "allow_reads",
    allow_all: "allow",
} as const

/** Off keeps the per-tool choices; every other preset drops them. */
export const withBuildKitPreset = (
    state: BuildKitUiState,
    preset: PickedPreset,
): BuildKitUiState =>
    preset === "deny_all"
        ? {...state, enabled: false}
        : {
              enabled: true,
              disabledOps: [],
              permissionOverrides: {},
              permissionDefault: DEFAULT_OF[preset],
          }

export const withBuildKitTool = (
    state: BuildKitUiState,
    op: string,
    choice: ToolChoice,
): BuildKitUiState => {
    const permissionOverrides = {...state.permissionOverrides}
    delete permissionOverrides[op]
    if (choice !== "deny") permissionOverrides[op] = choice
    const others = state.disabledOps.filter((key) => key !== op)
    return {
        ...state,
        disabledOps: choice === "deny" ? [...others, op] : others,
        permissionOverrides,
    }
}

export function useBuildKit(revisionId: string | null) {
    const id = revisionId ?? ""
    const overlay = useAtomValue(useMemo(() => workflowAgentTemplateOverlayAtomFamily(id), [id]))
    const [state, onChange] = useAtom(useMemo(() => workflowBuildKitUiStateAtomFamily(id), [id]))
    const scope = useAtomValue(useMemo(() => workflowBuildKitScopeAtomFamily(id), [id]))
    const migrate = useSetAtom(migrateBuildKitStateAtom)
    useEffect(() => {
        if (id && scope) migrate(id)
    }, [id, scope, migrate])
    const {tools, embeds} = useMemo(() => {
        const access = asObj(overlay?.op_access) ?? {}
        const tools: BuildKitTool[] = []
        const embeds: BuildKitEmbed[] = []
        for (const section of ["tools", "skills"]) {
            const entries = overlay?.[section]
            if (!Array.isArray(entries)) continue
            entries.forEach((entry, index) => {
                const tool = asObj(entry)
                if (!tool) return
                if (
                    section === "tools" &&
                    tool.type === "platform" &&
                    typeof tool.op === "string"
                ) {
                    const {name, description} = describeBuildKitPlatformTool(tool.op)
                    tools.push({
                        key: tool.op,
                        name,
                        description,
                        readOnly: access[tool.op] === "read",
                    })
                } else if ("@ag.embed" in tool) embeds.push(embedOf(tool, `${section}-${index}`))
            })
        }
        return {tools, embeds}
    }, [overlay])
    return {
        /** The playground adds a build kit to this agent. */
        present: Boolean(overlay && (tools.length || embeds.length || overlay.sandbox)),
        /** The choices belong to one agent; until it is known, nothing can be changed. */
        ready: Boolean(scope),
        state,
        onChange,
        tools,
        embeds,
    }
}
