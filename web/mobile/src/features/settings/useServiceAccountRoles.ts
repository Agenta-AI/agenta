import {fetchOfferedRoles} from "@agenta/entities/organization"
import {useQuery} from "@tanstack/react-query"

/** The roles a service account may get: the ones the plan offers, never the owner role. */
export const useServiceAccountRoles = (projectId: string, enabled: boolean) => {
    const query = useQuery({
        queryKey: ["offered-roles", "service-accounts", projectId],
        queryFn: () => fetchOfferedRoles(projectId),
        enabled: Boolean(projectId) && enabled,
        staleTime: 60_000,
    })
    return (query.data ?? []).map((entry) => entry.role_name).filter((role) => role !== "owner")
}
