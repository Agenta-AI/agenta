/** The Agenta tools of an agent: which exist, what the agent allows, and the preset it adds up to. */
import {useMemo} from "react"

import {
    ALWAYS_ALLOW_AGENTA_TOOLS,
    agentaToolsAccessAtom,
    readAgentaTools,
    workflowBuildKitOverlayAtomFamily,
    workflowBuildKitUiStateAtomFamily,
    writeAgentaTools,
    type AgentaToolsMap,
} from "@agenta/entities/workflow"
import {firstReadFailed} from "@agenta/shared/utils"
import type {PaneLoad} from "@agenta/ui/pane"
import {useAtomValue} from "jotai"

import {useAgentConfigScope} from "./agentConfigScope"
import {toolChoiceOptions, type PickedPreset, type ToolChoice, type ToolPreset} from "./toolPresets"

/** Every Agenta tool, and whether it only reads. */
export type AgentaToolsAccess = Record<string, "read" | "write">

/** What each preset sets a tool to. Off leaves an empty map, never removes the entry. */
function presetValue(preset: PickedPreset, op: string, readOnly: boolean) {
    if (preset === "deny_all") return undefined
    // The server never asks about these: on is "allow".
    if (ALWAYS_ALLOW_AGENTA_TOOLS.has(op)) return "allow"
    if (preset === "allow_all") return "allow"
    if (preset === "always_ask") return "ask"
    return readOnly ? "allow" : "ask"
}

/** What a row shows; an on/off tool stored as "ask" (YAML, the API) runs as "allow". */
export const shownAgentaTool = (tools: AgentaToolsMap, op: string): ToolChoice => {
    const value = tools[op] ?? "deny"
    return value === "ask" && ALWAYS_ALLOW_AGENTA_TOOLS.has(op) ? "allow" : value
}

/** The presets with the number of tools that each one would change. */
const presetChanges = (tools: AgentaToolsMap, access: AgentaToolsAccess) => {
    // An on/off tool says nothing about the agent-wide preset, except that Off means all off.
    const entries = Object.entries(access).filter(([op]) => !ALWAYS_ALLOW_AGENTA_TOOLS.has(op))
    const onOffToolOn = Object.keys(access).some(
        (op) => ALWAYS_ALLOW_AGENTA_TOOLS.has(op) && shownAgentaTool(tools, op) === "allow",
    )
    return (["deny_all", "allow_all", "always_ask", "ask_writes"] as const)
        .filter((preset) => !(preset === "deny_all" && onOffToolOn))
        .map((preset) => ({
            preset,
            count: entries.filter(
                ([op, kind]) => tools[op] !== presetValue(preset, op, kind === "read"),
            ).length,
        }))
}

/** The preset the tools' permissions match, or "custom". */
export const agentaToolsPreset = (tools: AgentaToolsMap, access: AgentaToolsAccess): ToolPreset =>
    presetChanges(tools, access).find(({count}) => count === 0)?.preset ?? "custom"

/** How many tools differ from the nearest preset. */
export const agentaToolsChanges = (tools: AgentaToolsMap, access: AgentaToolsAccess): number =>
    Math.min(...presetChanges(tools, access).map(({count}) => count))

/** Every tool set as the preset says. */
export const agentaToolsOf = (preset: PickedPreset, access: AgentaToolsAccess): AgentaToolsMap => {
    const next: AgentaToolsMap = {}
    for (const [op, kind] of Object.entries(access)) {
        const value = presetValue(preset, op, kind === "read")
        if (value) next[op] = value
    }
    return next
}

/** One tool changed; Off leaves the map without it. */
export const withAgentaTool = (
    tools: AgentaToolsMap,
    op: string,
    choice: ToolChoice,
): AgentaToolsMap => {
    const next = {...tools}
    delete next[op]
    if (choice !== "deny") next[op] = choice
    return next
}

/** A tool the server never asks about is only on or off; a fixed one is never off. */
export const agentaToolOptions = (op: string, fixed: boolean) =>
    toolChoiceOptions([
        ...(ALWAYS_ALLOW_AGENTA_TOOLS.has(op) ? (["ask"] as const) : []),
        ...(fixed ? (["deny"] as const) : []),
    ])

/** The agent's `agenta_tools` entry with `next` written into its tool list. */
export const withAgentaTools = (
    config: Record<string, unknown>,
    next: AgentaToolsMap,
): Record<string, unknown> => ({
    ...config,
    tools: writeAgentaTools(Array.isArray(config.tools) ? config.tools : [], next),
})

/** The access list as a load; an error keeps no stale list, because its rows could not be trusted. */
type AgentaToolsLoad =
    | Exclude<PaneLoad<AgentaToolsAccess>, {kind: "error" | "no-access"}>
    | {
          kind: "error"
          onRetry: () => void
          retrying: boolean
      }

/** The Agenta tools of the agent in `config`. A ready list is empty where the deployment has none. */
export function useAgentaTools(config: Record<string, unknown>, revisionId: string | null) {
    const accessQuery = useAtomValue(agentaToolsAccessAtom)
    const overlay = useAtomValue(
        useMemo(() => workflowBuildKitOverlayAtomFamily(revisionId ?? ""), [revisionId]),
    )
    const buildKit = useAtomValue(
        useMemo(() => workflowBuildKitUiStateAtomFamily(revisionId ?? ""), [revisionId]),
    )
    const tools = useMemo(
        () => readAgentaTools(Array.isArray(config.tools) ? config.tools : []) ?? {},
        [config.tools],
    )
    // The builder's own entry lists its tools; the deployment's list only says which ones just read.
    const fixed = useAgentConfigScope()?.agentaToolsFixed ?? false
    const deployed = accessQuery.data
    const access = useMemo<AgentaToolsAccess>(
        () =>
            fixed
                ? Object.fromEntries(
                      Object.keys(tools).map((op) => [op, deployed?.[op] ?? "write"] as const),
                  )
                : (deployed ?? {}),
        [fixed, tools, deployed],
    )
    // Only a tool the build kit really adds wins over the agent's own entry in the playground.
    const kitOps = buildKit.enabled ? Object.keys(asRecord(overlay?.op_access)) : []
    // The builder's configuration has no build kit settings, so a fixed list never names them.
    const buildKitWins =
        !fixed && kitOps.some((op) => op in access && !buildKit.disabledOps.includes(op))
    const load: AgentaToolsLoad =
        !fixed && (accessQuery.isError || firstReadFailed(accessQuery))
            ? {
                  kind: "error",
                  onRetry: () => void accessQuery.refetch(),
                  retrying: accessQuery.isFetching,
              }
            : accessQuery.isPending && accessQuery.fetchStatus === "fetching"
              ? {kind: "loading"}
              : {kind: "ready", value: access}
    return {load, tools, fixed, buildKitWins}
}

const asRecord = (value: unknown): object => (value && typeof value === "object" ? value : {})
