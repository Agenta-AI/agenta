import {useCallback} from "react"

import {archiveWorkflow, unarchiveWorkflow, updateWorkflow} from "@agenta/entities/workflow"
import {createT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import agentActionsCatalog from "@agenta/i18n/catalogs/entityUi.agentActions"
import {projectIdAtom} from "@agenta/shared/state"
import {usePaneToast} from "@agenta/ui/pane"
import {useQueryClient} from "@tanstack/react-query"
import {useAtomValue, useSetAtom} from "jotai"

import {agentActionRequestAtom} from "./AgentActionHost"

// Toasts are opened from callbacks, so they translate at call time.
const tNow = createT(agentActionsCatalog, commonCatalog)

export interface AgentActionTarget {
    id: string
    name?: string | null
    slug?: string | null
}

/** The rename write on its own, so an inline editor can commit without the dialog. */
export const useRenameAgent = () => {
    const queryClient = useQueryClient()
    const projectId = useAtomValue(projectIdAtom) ?? ""
    const toast = usePaneToast()

    return useCallback(
        async (id: string, name: string): Promise<boolean> => {
            const run = async (): Promise<boolean> => {
                try {
                    await updateWorkflow(projectId, {id, name})
                } catch {
                    toast.show({
                        id: `agent-rename-${id}`,
                        kind: "error",
                        text: tNow("entityUi.agentActions.couldNotRename"),
                        action: {label: tNow("common.retry"), onSelect: () => void run()},
                    })
                    return false
                }
                void queryClient.invalidateQueries({queryKey: ["workflows"]})
                void queryClient.invalidateQueries({queryKey: ["agent-workflows"]})
                return true
            }
            return run()
        },
        [projectId, queryClient, toast],
    )
}

/**
 * The restore write on its own: unarchive, then refresh the lists that show the agent. It reports
 * through its result and never toasts, because the host knows which noun and which surface.
 */
export const useRestoreWorkflow = () => {
    const queryClient = useQueryClient()
    const projectId = useAtomValue(projectIdAtom) ?? ""

    return useCallback(
        async (id: string): Promise<boolean> => {
            try {
                await unarchiveWorkflow(projectId, id)
            } catch (error) {
                console.error("Failed to restore the agent", error)
                return false
            }
            // Wait for the lists, so a caller guarding against a second press holds until the row
            // has left the archived list.
            await Promise.all([
                queryClient.invalidateQueries({queryKey: ["workflows"]}),
                queryClient.invalidateQueries({queryKey: ["agent-workflows"]}),
            ])
            return true
        },
        [projectId, queryClient],
    )
}

/** The description write on its own, for an inline editor. An empty string clears it. */
export const useUpdateAgentDescription = () => {
    const queryClient = useQueryClient()
    const projectId = useAtomValue(projectIdAtom) ?? ""
    const toast = usePaneToast()

    return useCallback(
        async (id: string, description: string): Promise<boolean> => {
            try {
                await updateWorkflow(projectId, {id, description})
            } catch {
                toast.show({
                    id: `agent-description-${id}`,
                    kind: "error",
                    text: tNow("entityUi.agentActions.couldNotUpdateDescription"),
                })
                return false
            }
            void queryClient.invalidateQueries({queryKey: ["workflows"]})
            void queryClient.invalidateQueries({queryKey: ["agent-workflows"]})
            return true
        },
        [projectId, queryClient, toast],
    )
}

/**
 * Everything you can do to an agent from its own surfaces, defined once — the same shape
 * [[useSessionActions]] gives sessions.
 *
 * A host with a richer flow of its own (the desktop's app-management modals, which also refresh
 * its apps cache) overrides `rename`/`remove` at the menu; a host without one gets these.
 */
export const useAgentActions = () => {
    const queryClient = useQueryClient()
    const projectId = useAtomValue(projectIdAtom) ?? ""
    const renameAgent = useRenameAgent()
    const ask = useSetAtom(agentActionRequestAtom)
    const toast = usePaneToast()

    const revalidate = useCallback(() => {
        void queryClient.invalidateQueries({queryKey: ["workflows"]})
        void queryClient.invalidateQueries({queryKey: ["agent-workflows"]})
    }, [queryClient])

    /** `messages` are the caller's own toasts, already translated. */
    const copy = useCallback(
        async (value: string, messages: {copied: string; failed: string}) => {
            try {
                await navigator.clipboard.writeText(value)
                toast.show({id: "agent-copy", kind: "success", text: messages.copied})
            } catch {
                toast.show({id: "agent-copy", kind: "error", text: messages.failed})
            }
        },
        [toast],
    )

    const rename = useCallback(
        (target: AgentActionTarget) =>
            ask({
                open: true,
                request: {
                    kind: "rename",
                    name: target.name?.trim() ?? "",
                    run: (name) => renameAgent(target.id, name),
                },
            }),
        [ask, renameAgent],
    )

    const remove = useCallback(
        (target: AgentActionTarget) => {
            const archive = async () => {
                try {
                    await archiveWorkflow(projectId, target.id)
                } catch {
                    toast.show({
                        id: `agent-archive-${target.id}`,
                        kind: "error",
                        text: tNow("entityUi.agentActions.couldNotArchive"),
                        action: {label: tNow("common.retry"), onSelect: () => void archive()},
                    })
                    return
                }
                revalidate()
            }
            ask({
                open: true,
                request: {kind: "archive", name: target.name?.trim() ?? "", run: archive},
            })
        },
        [ask, projectId, revalidate, toast],
    )

    return {copy, rename, remove}
}
