import {useCallback} from "react"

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

    const refresh = useCallback(
        () =>
            getHostQueryClient().invalidateQueries({
                queryKey: serviceAccountsQueryKey(projectId),
            }),
        [projectId],
    )

    const run = useCallback(
        async <T>(work: () => Promise<T>): Promise<T> => {
            const result = await work()
            await refresh()
            return result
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
        /** The list answered after this screen mounted, and no refetch is running: a fresh list. */
        fresh: query.isFetchedAfterMount && query.fetchStatus !== "fetching",
        /** The list is from the cache and was not fetched for this screen. */
        stale: query.isSuccess && !query.isFetchedAfterMount && query.fetchStatus !== "fetching",
        failed: query.isError && query.fetchStatus !== "fetching",
        retry: () => void query.refetch(),
        create,
        setRole,
        remove,
    }
}
