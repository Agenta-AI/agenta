/**
 * The parts of Advanced that apply to an agent: Execution (more than one sandbox), Agenta tools
 * (the deployment offers some) and Build kit (the playground adds one). The Advanced section and
 * the Advanced view both read this, so a part shows in the list exactly when the row shows.
 */
import type {SchemaProperty} from "@agenta/entities/shared"

import {useAgentaToolsData} from "./AgentaToolsSection"
import {useAgentConfigLimits, type AdvancedPartKey} from "./agentConfigLimits"
import {useSandboxChoice} from "./sandboxChoice"
import {useBuildKit} from "./useBuildKit"

export const useAdvancedParts = (
    schema: SchemaProperty | null | undefined,
    config: Record<string, unknown>,
    revisionId: string | null,
) => {
    const sandbox = useSandboxChoice(schema, config)
    const agentaTools = useAgentaToolsData(config, revisionId)
    const {hasBuildKitOverlay} = useBuildKit({revisionId})
    // A container with limits (the builder) shows only the parts it lists.
    const limits = useAgentConfigLimits()
    const shows = (part: AdvancedPartKey) => !limits || limits.advancedParts.has(part)
    const execution = shows("execution") && sandbox.hasExecutionGroup
    const tools =
        shows("agentaTools") && (agentaTools.status === "ready" || agentaTools.status === "error")
    const buildKit = shows("buildKit") && hasBuildKitOverlay
    return {
        sandbox,
        agentaTools,
        execution,
        tools,
        buildKit,
        /** The sandbox may be named on the Advanced row: its Execution part can show. */
        sandboxShown: shows("execution"),
        any: execution || tools || buildKit,
    }
}
