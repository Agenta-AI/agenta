import {useState} from "react"

import {readAgentaTools} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import buildKitCatalog from "@agenta/i18n/catalogs/entityUi.buildKit"
import configItemsCatalog from "@agenta/i18n/catalogs/entityUi.configItems"
import modelHarnessCatalog from "@agenta/i18n/catalogs/entityUi.modelHarness"
import {Button} from "@agenta/ui/ui"
import {useViewForm, useViewTitle, type ViewProps} from "@agenta/ui/view-stack"

import {ToolPermissionsSkeleton} from "../../DrawerSkeletons"
import {
    agentaToolEditsBetween,
    applyAgentaToolEdits,
    type AgentaToolEdits,
} from "../agentaToolEdits"
import {AgentaToolsSection, useAgentaToolsData, withAgentaTools} from "../AgentaToolsSection"
import {ADVANCED_PART_ICONS} from "../sections/AdvancedPartRows"
import {useAgentConfigWriter} from "../useAgentConfigWriter"

import {AdvancedPartHeader} from "./AdvancedPartHeader"
import type {AdvancedViewParams} from "./advancedViews"

/**
 * Today's Agenta tools body. The form keeps only the tools the person edited and shows them over
 * the current configuration, so a change made elsewhere while the view is open (the approval
 * card's "Always auto-approve") shows here. Save applies only the edited tools to the latest
 * configuration; auto-save saves.
 */
const AgentaToolsViewBody = ({target}: ViewProps<AdvancedViewParams>) => {
    const t = useT(modelHarnessCatalog, configItemsCatalog, buildKitCatalog, commonCatalog)
    const writer = useAgentConfigWriter(target.kind === "agent_draft" ? target.revisionId : "")
    const data = useAgentaToolsData(writer.agent, writer.revisionId)
    const [edits, setEdits] = useState<AgentaToolEdits>({})
    const shown = applyAgentaToolEdits(data.tools, edits)
    useViewTitle(t("entityUi.modelHarness.agentaTools"))
    useViewForm({
        dirty: Object.keys(agentaToolEditsBetween(data.tools, shown)).length > 0,
        valid: !writer.readOnly,
        save: async () => {
            if (writer.readOnly) return false
            if (Object.keys(edits).length)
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
    })

    return (
        <div className="flex min-h-0 flex-1 flex-col">
            <AdvancedPartHeader
                icon={ADVANCED_PART_ICONS.agentaTools}
                title={t("entityUi.modelHarness.agentaTools")}
                description={
                    // The playground note is said once here, not on every row it touches.
                    Object.keys(data.access).some((op) => data.buildKitOps.has(op))
                        ? `${t("entityUi.buildKit.agentaToolsHint")} ${t("entityUi.buildKit.agentaToolsPlaygroundNote")}`
                        : t("entityUi.buildKit.agentaToolsHint")
                }
            />
            {data.status === "loading" ? (
                <ToolPermissionsSkeleton account="none" />
            ) : data.status === "error" ? (
                // What happened and the fix, in the permission list's place (STATE-03).
                <div className="flex flex-col items-start gap-3 px-4 py-4">
                    <span className="text-meta text-muted-foreground">
                        {t("entityUi.buildKit.couldNotLoadAgentaTools")}
                    </span>
                    <Button variant="outline" size="sm" onClick={() => void data.retry()}>
                        {t("common.tryAgain")}
                    </Button>
                </div>
            ) : (
                <AgentaToolsSection
                    tools={shown}
                    // The edits are what differs from the configuration now, so a tool turned
                    // back to its value holds no edit and a later grant to it shows here.
                    onChange={(next) => setEdits(agentaToolEditsBetween(data.tools, next))}
                    access={data.access}
                    readOnly={writer.readOnly}
                    fixed={data.fixed}
                />
            )}
        </div>
    )
}

export default AgentaToolsViewBody
