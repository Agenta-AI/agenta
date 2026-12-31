import {fetchOfferedRoles} from "@agenta/entities/organization"
import {useQuery} from "@tanstack/react-query"

/**
 * The roles this project's plan offers for a member invite, a role change and a service account.
 * The project decides the organization and so the plan, so it is the whole key.
 */
export const useOfferedRoles = (projectId: string, enabled: boolean) => {
    const query = useQuery({
        queryKey: ["offered-roles", projectId],
        queryFn: () => fetchOfferedRoles(projectId),
        enabled: Boolean(projectId) && enabled,
        staleTime: 60_000,
    })
    return {
        roles: (query.data ?? []).map((entry) => entry.role_name),
        loading: query.isPending && query.fetchStatus === "fetching",
        failed: query.isError,
        retry: () => void query.refetch(),
    }
}
