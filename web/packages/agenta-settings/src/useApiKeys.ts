import {useCallback, useMemo, useState} from "react"

import {getHostQueryClient} from "@agenta/shared/api"
import {projectIdAtom} from "@agenta/shared/state"
import {useAtomValue} from "jotai"

import {createApiKey, deleteApiKey} from "./api/apiKeys"
import {apiKeysQueryAtomFamily, apiKeysQueryKey} from "./apiKeysQuery"

/**
 * One row of a key table, personal or service. `id` is what the delete route takes: the prefix
 * for a personal key, the key id for a service key. The table keys rows off `key`.
 */
export interface ApiKeyRow {
    key: string
    id: string
    prefix: string
    created_at?: string | null
    expires_at?: string | null
    last_used_at?: string | null
}

export interface UseApiKeysOptions {
    /** The owning workspace. Empty until org data resolves; the hook simply waits. */
    workspaceId: string
    canEdit: boolean
    /**
     * A key was created. It is returned ONCE and cannot be retrieved again, so the host must
     * show it immediately and offer a copy.
     */
    onCreated: (secret: string) => void
    /** The workspace has not loaded yet, so a key cannot be scoped. */
    onWorkspacePending?: () => void
    /**
     * A create or revoke was refused or failed. Without this the failure only reaches the
     * console, and a host whose edit gate is optimistic shows a button that silently does nothing.
     */
    onError?: (verb: "create" | "delete", error: unknown) => void
}

/**
 * The caller's personal API keys in the project: the list, and the create/revoke verbs.
 *
 * Headless: the host brings its own revoke confirm (it calls `remove` once the reader agrees) and
 * the one-time reveal of a new key.
 */
export const useApiKeys = ({
    workspaceId,
    canEdit,
    onCreated,
    onWorkspacePending,
    onError,
}: UseApiKeysOptions) => {
    const [creating, setCreating] = useState(false)
    const [deleting, setDeleting] = useState(false)

    const projectId = useAtomValue(projectIdAtom)
    const query = useAtomValue(useMemo(() => apiKeysQueryAtomFamily(workspaceId), [workspaceId]))
    const keys = useMemo<ApiKeyRow[]>(() => query.data ?? [], [query.data])
    // A disabled query is pending forever, so it cannot stand in for "loading".
    const listing = query.fetchStatus === "fetching"
    // A refused or failed read is an error state, never "no keys yet".
    const failed = query.isError && !listing
    const retry = useCallback(() => void query.refetch(), [query])

    /** Refetch after a mutation. The cache is the list now, so nothing writes rows by hand. */
    const list = useCallback(() => {
        void getHostQueryClient().invalidateQueries({
            queryKey: apiKeysQueryKey(workspaceId, projectId),
        })
    }, [projectId, workspaceId])

    /** Revokes a key the reader already confirmed. */
    const remove = useCallback(
        async (row: ApiKeyRow) => {
            if (!canEdit) return
            setDeleting(true)
            try {
                await deleteApiKey(row.id)
                list()
            } catch (error) {
                console.error(error)
                onError?.("delete", error)
            } finally {
                setDeleting(false)
            }
        },
        [canEdit, list, onError],
    )

    const create = useCallback(async () => {
        if (!canEdit) return
        if (!workspaceId.trim()) {
            onWorkspacePending?.()
            return
        }
        setCreating(true)
        try {
            const created = await createApiKey(workspaceId)
            list()
            onCreated(created)
        } catch (error) {
            console.error(error)
            onError?.("create", error)
        } finally {
            setCreating(false)
        }
    }, [canEdit, list, onCreated, onError, onWorkspacePending, workspaceId])

    return {keys, listing, failed, retry, creating, deleting, list, create, remove}
}
