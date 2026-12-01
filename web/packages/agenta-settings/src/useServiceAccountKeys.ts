import {useCallback, useMemo, useState} from "react"

import {
    createServiceAccountKey,
    deleteServiceAccountKey,
    serviceAccountKeysQueryAtomFamily,
    serviceAccountKeysQueryKey,
    serviceAccountsQueryKey,
} from "@agenta/entities/serviceAccount"
import {getHostQueryClient} from "@agenta/shared/api"
import {projectIdAtom} from "@agenta/shared/state"
import {useAtomValue} from "jotai"

import type {ApiKeyRow} from "./useApiKeys"

export interface UseServiceAccountKeysOptions {
    serviceAccountId: string
    canEdit: boolean
    /** Confirm a revoke; resolving false leaves the key alone. */
    confirmDelete: (row: ApiKeyRow) => Promise<boolean>
    /** The raw key, returned once: the host shows it at once and offers a copy. */
    onCreated: (secret: string) => void
    onError?: (verb: "create" | "delete", error: unknown) => void
}

/** A service account's keys in the shape of the key table. A service key is deleted by its id. */
export const useServiceAccountKeys = ({
    serviceAccountId,
    canEdit,
    confirmDelete,
    onCreated,
    onError,
}: UseServiceAccountKeysOptions) => {
    const projectId = useAtomValue(projectIdAtom)
    const query = useAtomValue(serviceAccountKeysQueryAtomFamily(serviceAccountId))
    const [creating, setCreating] = useState(false)
    const [deleting, setDeleting] = useState(false)

    const keys = useMemo<ApiKeyRow[]>(
        () =>
            (query.data ?? []).map((item) => ({
                key: item.id,
                id: item.id,
                prefix: item.prefix,
                created_at: item.created_at ?? null,
                expires_at: item.expires_at ?? null,
            })),
        [query.data],
    )
    const listing = query.fetchStatus === "fetching"

    // The account's key count shows on the list, so both refresh.
    const refresh = useCallback(() => {
        const client = getHostQueryClient()
        void client.invalidateQueries({
            queryKey: serviceAccountKeysQueryKey(projectId, serviceAccountId),
        })
        void client.invalidateQueries({queryKey: serviceAccountsQueryKey(projectId)})
    }, [projectId, serviceAccountId])

    const create = useCallback(async () => {
        if (!canEdit || !projectId) return
        setCreating(true)
        try {
            const secret = await createServiceAccountKey(projectId, serviceAccountId)
            refresh()
            onCreated(secret)
        } catch (error) {
            console.error(error)
            onError?.("create", error)
        } finally {
            setCreating(false)
        }
    }, [canEdit, onCreated, onError, projectId, refresh, serviceAccountId])

    const remove = useCallback(
        async (row: ApiKeyRow) => {
            if (!canEdit || !projectId) return
            if (!(await confirmDelete(row))) return
            setDeleting(true)
            try {
                await deleteServiceAccountKey(projectId, serviceAccountId, row.id)
                refresh()
            } catch (error) {
                console.error(error)
                onError?.("delete", error)
            } finally {
                setDeleting(false)
            }
        },
        [canEdit, confirmDelete, onError, projectId, refresh, serviceAccountId],
    )

    return {
        keys,
        listing,
        failed: query.isError && !listing,
        retry: () => void query.refetch(),
        creating,
        deleting,
        create,
        remove,
    }
}
