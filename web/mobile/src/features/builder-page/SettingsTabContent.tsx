import {useState, type MutableRefObject} from "react"

import {
    builderAgentRevisionIdQueryAtom,
    builderAgentWorkflowIdAtom,
} from "@agenta/entities/workflow"
import {isEmbedRefSkill} from "@agenta/entity-ui/drill-in"
import {useT} from "@agenta/i18n"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import {AgentRevisionStatus} from "@agenta/playground-ui/agent-page-header"
import {useMediaQuery} from "@agenta/ui/hooks"
import {useAtomValue} from "jotai"

import {AgentConfigHost, type AgentEditorLimits} from "../agent-layout/AgentConfigHost"
import type {PageViewStackGuardApi} from "../agent-pages/PageViewStackGuard"
import {ConfigPane} from "../chat/ConfigPane"

import {SettingsTabRoot, type BuilderSettingsSection} from "./SettingsTabRoot"

/**
 * What a project may change on the builder: its integrations, MCP servers and skill references,
 * each asking first or denied. The builder's own skills are code and stay hidden.
 */
const BUILDER_LIMITS: AgentEditorLimits = {
    sections: ["tools", "mcp", "skills"],
    isSkillShown: isEmbedRefSkill,
    // The server refuses any other permission on the builder (`_ASK_OR_DENY`).
    allowedPermissions: ["ask", "deny"],
}

/** The Settings tab: the builder settings list, then the builder's tools in the session playground's sections. */
export const SettingsTabContent = ({
    guardRef,
    projectId,
    request,
    onRequestDone,
}: {
    guardRef: MutableRefObject<PageViewStackGuardApi | null>
    projectId: string
    request: BuilderSettingsSection | null
    onRequestDone: () => void
}) => {
    const t = useT(builderPageCatalog)
    const readId = useAtomValue(builderAgentRevisionIdQueryAtom).data ?? null
    // Edits made before the builder is read again must build on the revision just committed.
    const [committed, setCommitted] = useState<{id: string; over: string | null} | null>(null)
    const revisionId = committed && committed.over === readId ? committed.id : readId
    const agentId = useAtomValue(builderAgentWorkflowIdAtom)
    // The builder page shows the pane full screen below 768 px, so its views take the phone chrome.
    const phone = useMediaQuery("(max-width: 767.98px)")
    return (
        <AgentConfigHost
            agentId={agentId ?? ""}
            revisionId={revisionId}
            projectId={projectId}
            readChannels={false}
            rootTitle={t("builder.page.kindSettings")}
            phone={phone}
            onWorkflowRevisionCommitted={(id) => setCommitted({id, over: readId})}
            guardRef={guardRef}
            limits={BUILDER_LIMITS}
        >
            {() => (
                <div className="ag-panel-raised flex h-full min-h-0 flex-col">
                    <SettingsTabRoot request={request} onRequestDone={onRequestDone} />
                    <div className="flex items-start gap-2 px-4 pt-3">
                        <p className="min-w-0 flex-1 text-meta text-muted-foreground">
                            {t("builder.page.settingsSharedNote")}
                        </p>
                        {/* Quiet: shows only a failed save, with its reason and a retry. */}
                        {revisionId ? (
                            <AgentRevisionStatus quiet revisionId={revisionId} phone={phone} />
                        ) : null}
                    </div>
                    {revisionId ? (
                        <div className="min-h-0 flex-1">
                            <ConfigPane entityId={revisionId} column />
                        </div>
                    ) : null}
                </div>
            )}
        </AgentConfigHost>
    )
}
