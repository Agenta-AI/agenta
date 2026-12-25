/**
 * The parts of Advanced that apply to an agent: Sandbox (more than one to pick), Agenta tools (the
 * deployment has some) and Build kit (the playground adds one). The Agent tab and the Advanced
 * view both read this, so a part is listed exactly when the row shows.
 */
import type {SchemaProperty} from "@agenta/entities/shared"

import {agentaToolsPreset, useAgentaTools} from "./agentaTools"
import {useAgentConfigScope, type AdvancedPartKey} from "./agentConfigScope"
import {useSandboxChoice} from "./sandboxChoice"
import {toolPresetLabel} from "./toolPresets"
import {buildKitPreset, useBuildKit} from "./useBuildKit"

export interface AdvancedPart {
    key: AdvancedPartKey
    /** The current value; none when it did not load. */
    value?: string
}

export const useAdvancedParts = (
    schema: SchemaProperty | null | undefined,
    config: Record<string, unknown>,
    revisionId: string | null,
) => {
    const sandbox = useSandboxChoice(schema, config)
    const {load, tools} = useAgentaTools(config, revisionId)
    const kit = useBuildKit(revisionId)
    // A container with a scope (the builder) shows only the parts it lists.
    const scope = useAgentConfigScope()
    const shows = (part: AdvancedPartKey) => !scope || scope.advancedParts.has(part)
    const parts: AdvancedPart[] = []
    if (shows("sandbox") && sandbox.canChoose) parts.push({key: "sandbox", value: sandbox.label})
    if (shows("agentaTools")) {
        if (load.kind === "error") parts.push({key: "agentaTools"})
        else if (load.kind === "ready" && Object.keys(load.value).length > 0)
            parts.push({
                key: "agentaTools",
                value: toolPresetLabel(agentaToolsPreset(tools, load.value)),
            })
    }
    if (shows("buildKit") && kit.present)
        parts.push({key: "buildKit", value: toolPresetLabel(buildKitPreset(kit.state, kit.tools))})
    return {
        parts,
        sandbox,
        /** This container may name the sandbox. */
        sandboxShown: shows("sandbox"),
    }
}
