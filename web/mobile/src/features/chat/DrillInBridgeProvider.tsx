import {type PropsWithChildren, useMemo} from "react"

import {EditorProvider} from "@agenta/editor/editor"
import {SharedEditor} from "@agenta/editor/shared-editor"
import {canViewSpansAtom} from "@agenta/entities/access"
import {shouldRequestInstanceOperationAtomFamily} from "@agenta/entities/instance"
import {
    DrillInUIProvider,
    GatewayToolsBridgeProvider,
    useWorkflowReferenceBridge,
    type DrillInUIComponents,
} from "@agenta/entity-ui/drill-in"
import {useLLMProviderConfig} from "@agenta/entity-ui/secretProvider"
import {openTraceDrawerAtom} from "@agenta/observability/traceDrawer"
import {isCloud} from "@agenta/shared/api"
import {useSkillsBridge} from "@agenta/skills-ui"
import {getDefaultStore, useAtomValue} from "jotai"
import {useRouter} from "next/router"

import {agentEntryHref} from "../agents/agentEntry"
import {useProjectPermission} from "../context/useProjectPermission"

const openTrace = ({traceId, spanId}: {traceId: string; spanId?: string | null}) => {
    if (!traceId) return
    getDefaultStore().set(openTraceDrawerAtom, {traceId, activeSpanId: spanId})
}

/**
 * The host facts the shared config panel reads off DrillInUIContext — the same set the desktop
 * provider supplies, from the same packages, so the two surfaces cannot drift.
 *
 * Only the "Open agent" link differs: it lands on this app's agent overview, not the desktop
 * playground, because routes are the one thing a host genuinely owns.
 *
 * What a commit leads to is the screen's call: the agent session pins the new revision to the
 * session, the prompt playground swaps it into its selection.
 */
export const DrillInBridgeProvider = ({
    children,
    projectId,
    onWorkflowRevisionCommitted,
}: PropsWithChildren<{
    projectId: string
    onWorkflowRevisionCommitted?: (revisionId: string) => void
}>) => {
    const {llmProviderConfig, overlay: llmProviderOverlay} = useLLMProviderConfig()
    const baseWorkflowReference = useWorkflowReferenceBridge()
    const router = useRouter()
    const {workspace_id: workspaceId} = router.query
    // A bare <a target="_blank">, so the `/m` basePath has to be spelled out here.
    const projectBase =
        typeof workspaceId === "string"
            ? `${router.basePath}/w/${workspaceId}/p/${projectId}`
            : null

    // Registry-backed "Add skill" flow — without this /m keeps the inline-skill editor.
    const skills = useSkillsBridge()

    const workflowReference = useMemo(
        () => ({
            ...baseWorkflowReference,
            agentHref: (workflowId: string) =>
                projectBase ? agentEntryHref(projectBase, workflowId) : null,
        }),
        [baseWorkflowReference, projectBase],
    )

    const canEditSecrets = useProjectPermission(projectId, "edit_secret")
    const canEditMounts = useProjectPermission(projectId, "edit_mounts")
    // No trace access, or an API without traces, no trace openers: the config pane and the delivery rows hide theirs.
    const shouldFetchTrace = useAtomValue(shouldRequestInstanceOperationAtomFamily("fetch_trace"))
    const canOpenTrace = useAtomValue(canViewSpansAtom) && shouldFetchTrace === true
    const permissions = useMemo(
        () => ({canEditSecrets, canEditMounts}),
        [canEditSecrets, canEditMounts],
    )

    // Deployment policy never changes at runtime; a stable identity keeps the context value stable.
    const deployment = useMemo(() => ({isCloud: isCloud()}), [])

    const components = useMemo(
        () =>
            ({
                llmProviderConfig,
                EditorProvider,
                SharedEditor,
                workflowReference,
                skills,
                openTrace: canOpenTrace ? openTrace : undefined,
                deployment,
                permissions,
                onWorkflowRevisionCommitted,
            }) as DrillInUIComponents,
        [
            canOpenTrace,
            llmProviderConfig,
            workflowReference,
            skills,
            deployment,
            permissions,
            onWorkflowRevisionCommitted,
        ],
    )

    return (
        <>
            <DrillInUIProvider components={components}>
                <GatewayToolsBridgeProvider>{children}</GatewayToolsBridgeProvider>
            </DrillInUIProvider>
            {llmProviderOverlay}
        </>
    )
}
