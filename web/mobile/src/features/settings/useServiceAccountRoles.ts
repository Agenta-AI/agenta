import {useOfferedRoles} from "./useOfferedRoles"

/** The offered roles a service account may get: never the owner role. */
export const useServiceAccountRoles = (projectId: string, enabled: boolean) => {
    const offered = useOfferedRoles(projectId, enabled)
    return {...offered, roles: offered.roles.filter((role) => role !== "owner")}
}
