import {previewAgentTemplateExport} from "@agenta/entities/workflow"
import {projectIdAtom} from "@agenta/shared/state"
import {atom, useSetAtom} from "jotai"
import {atomFamily} from "jotai-family"
import {atomWithQuery} from "jotai-tanstack-query"

/** The agent the Export agent modal is open for. `base` is the project URL, for the Builder. */
export interface AgentExportRequest {
    agentId: string
    name: string
    base: string
}

/** The one Export agent modal of the app, mounted by `AgentExportHost`. Null when closed. */
export const agentExportRequestAtom = atom<AgentExportRequest | null>(null)

/** Opens the Export agent modal for one agent. */
export const useOpenAgentExport = () => useSetAtom(agentExportRequestAtom)

export const agentExportPreviewQueryKey = (projectId: string | null, agentId: string) => [
    "agent-template-export-preview",
    projectId,
    agentId,
]

/** The export preview of one agent. Never kept once the modal closes: each open reads it fresh. */
export const agentExportPreviewQueryAtomFamily = atomFamily((agentId: string) =>
    atomWithQuery((get) => {
        const projectId = get(projectIdAtom)
        return {
            queryKey: agentExportPreviewQueryKey(projectId, agentId),
            queryFn: () => previewAgentTemplateExport(projectId as string, agentId),
            enabled: Boolean(projectId && agentId),
            gcTime: 0,
            retry: false,
            refetchOnWindowFocus: false,
        }
    }),
)
