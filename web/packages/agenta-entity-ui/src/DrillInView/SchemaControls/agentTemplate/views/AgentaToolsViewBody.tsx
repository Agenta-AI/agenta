import {useState} from "react"

import {readAgentaTools} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import advancedViewCatalog from "@agenta/i18n/catalogs/entityUi.advancedView"
import buildKitCatalog from "@agenta/i18n/catalogs/entityUi.buildKit"
import configItemsCatalog from "@agenta/i18n/catalogs/entityUi.configItems"
import {Banner, EmptyRow, ErrorBlock} from "@agenta/ui/composed"
import {PaneBody} from "@agenta/ui/pane"
import {useViewForm, useViewTitle, type ViewProps} from "@agenta/ui/view-stack"

import {
    agentaToolEditsBetween,
    applyAgentaToolEdits,
    type AgentaToolEdits,
} from "../agentaToolEdits"
import {
    agentaToolOptions,
    agentaToolsOf,
    agentaToolsPreset,
    shownAgentaTool,
    useAgentaTools,
    withAgentaTool,
    withAgentaTools,
} from "../agentaTools"
import {describeBuildKitPlatformTool} from "../buildKitDescriptors"
import {ToolPermissionBody} from "../ToolPermissionBody"
import {isPickedPreset, toolPresetOptions} from "../toolPresets"
import {useAgentConfigWriter} from "../useAgentConfigWriter"

import type {AdvancedViewParams} from "./advancedViews"
import {PART_ICON, PartHero, PartToolsSkeleton} from "./PartHero"

/**
 * The form keeps only the tools the person edited and shows them over the current configuration,
 * so a change made elsewhere while the view is open (the approval card's "Always allow") shows
 * here. Save applies only the edited tools to the latest configuration.
 */
const AgentaToolsViewBody = ({target}: ViewProps<AdvancedViewParams>) => {
    const t = useT(advancedViewCatalog, buildKitCatalog, configItemsCatalog)
    const writer = useAgentConfigWriter(target.kind === "agent_draft" ? target.revisionId : "")
    const {load, tools, fixed, buildKitWins} = useAgentaTools(writer.agent, writer.revisionId)
    const [edits, setEdits] = useState<AgentaToolEdits>({})
    const shown = applyAgentaToolEdits(tools, edits)
    useViewTitle(t("entityUi.advancedView.agentaTools"))
    useViewForm({
        dirty: Object.keys(agentaToolEditsBetween(tools, shown)).length > 0,
        blocked: null,
        save: async () => {
            writer.update((agent) =>
                withAgentaTools(
                    agent,
                    applyAgentaToolEdits(
                        readAgentaTools(Array.isArray(agent.tools) ? agent.tools : []) ?? {},
                        edits,
                    ),
                ),
            )
            return true
        },
        leaveDescription: t("entityUi.configItems.saveOrDiscardDraft"),
        ...(writer.readOnly || load.kind !== "ready" ? {actionRow: false as const} : {}),
    })

    switch (load.kind) {
        case "loading":
            return <PartToolsSkeleton />
        case "error":
            return (
                <PaneBody>
                    <ErrorBlock
                        title={t("entityUi.buildKit.couldNotLoadAgentaTools")}
                        onRetry={load.onRetry}
                        retrying={load.retrying}
                    />
                </PaneBody>
            )
        case "ready":
            break
    }

    const access = load.value
    const rows = Object.entries(access).map(([op, kind]) => {
        const {name, description} = describeBuildKitPlatformTool(op)
        return {key: op, name, description, readOnly: kind === "read"}
    })
    // A tool turned back to its value holds no edit, so a later grant to it shows here.
    const change = (next: typeof tools) => setEdits(agentaToolEditsBetween(tools, next))
    return (
        <PaneBody>
            <PartHero part="agentaTools" />
            {buildKitWins ? (
                <Banner tone="info">{t("entityUi.buildKit.agentaToolsPlaygroundNote")}</Banner>
            ) : null}
            {rows.length === 0 ? (
                <EmptyRow icon={PART_ICON.agentaTools}>
                    {t("entityUi.buildKit.noAgentaTools")}
                </EmptyRow>
            ) : (
                <ToolPermissionBody
                    catalog={{
                        kind: "ready",
                        tools: rows,
                        empty: {title: t("entityUi.buildKit.noAgentaTools")},
                    }}
                    denyIsRed={false}
                    disabled={writer.readOnly}
                    valueOf={(tool) => shownAgentaTool(shown, tool.key)}
                    optionsOf={(op) => agentaToolOptions(op, fixed)}
                    onChangeTool={(op, permission) => {
                        if (permission === "inherit" || permission === "allow_reads") return
                        change(withAgentaTool(shown, op, permission))
                    }}
                    presets={{
                        options: toolPresetOptions({fixed}),
                        value: agentaToolsPreset(shown, access),
                        overrideCount: 0,
                        onPick: (preset) => {
                            if (isPickedPreset(preset)) change(agentaToolsOf(preset, access))
                        },
                    }}
                />
            )}
        </PaneBody>
    )
}

export default AgentaToolsViewBody
