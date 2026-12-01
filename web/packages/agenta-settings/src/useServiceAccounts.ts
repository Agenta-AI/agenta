import {useCallback, useState} from "react"

import {
    createServiceAccount,
    deleteServiceAccount,
    editServiceAccount,
    serviceAccountsQueryAtom,
    serviceAccountsQueryKey,
    type ServiceAccount,
    type ServiceAccountInput,
} from "@agenta/entities/serviceAccount"
import {getHostQueryClient} from "@agenta/shared/api"
import {projectIdAtom} from "@agenta/shared/state"
import {useAtomValue} from "jotai"

/**
 * The project's service accounts: the list, and create, role change and delete.
 *
 * Each verb throws on failure, so the host says what went wrong where the reader acted.
 */
export const useServiceAccounts = () => {
    const projectId = useAtomValue(projectIdAtom) ?? ""
    const query = useAtomValue(serviceAccountsQueryAtom)
    const [saving, setSaving] = useState(false)

    const refresh = useCallback(
        () =>
            getHostQueryClient().invalidateQueries({
                queryKey: serviceAccountsQueryKey(projectId),
            }),
        [projectId],
    )

    const run = useCallback(
        async <T>(work: () => Promise<T>): Promise<T> => {
            setSaving(true)
            try {
                const result = await work()
                await refresh()
                return result
            } finally {
                setSaving(false)
            }
        },
        [refresh],
    )

    const create = useCallback(
        (input: ServiceAccountInput) => run(() => createServiceAccount(projectId, input)),
        [projectId, run],
    )

    const setRole = useCallback(
        (account: ServiceAccount, role: string) =>
            run(() =>
                editServiceAccount(projectId, account.id, {
                    name: account.name,
                    description: account.description ?? null,
                    role,
                }),
            ),
        [projectId, run],
    )

    const remove = useCallback(
        (account: ServiceAccount) => run(() => deleteServiceAccount(projectId, account.id)),
        [projectId, run],
    )

    return {
        accounts: query.data ?? [],
        loading: query.isPending && query.fetchStatus === "fetching",
        /** The list has answered at least once. */
        loaded: query.isSuccess,
        failed: query.isError && query.fetchStatus !== "fetching",
        retry: () => void query.refetch(),
        saving,
        create,
        setRole,
        remove,
    }
}
