import {useMemo, useState} from "react"

import {useQuery} from "@tanstack/react-query"

import {groupByOrganization, type OrganizationGroup} from "../context/workspaceGroups"

import {fetchProjects, type ProjectsResult} from "@/lib/context"

/** Projects grouped by organization, with the current group and project; one shared query. */
export const useOrganizationProjects = (workspaceId: string, projectId: string) => {
    const query = useQuery({
        queryKey: ["mobile", "projects"],
        queryFn: () => fetchProjects(),
        staleTime: 30_000,
    })
    // A failed refresh keeps the names that were there.
    const [known, setKnown] = useState<Extract<ProjectsResult, {kind: "ok"}>>()
    const latest = query.data?.kind === "ok" ? query.data : known
    if (latest !== known) setKnown(latest)
    const groups = useMemo<OrganizationGroup[]>(
        () => (latest ? groupByOrganization(latest.projects) : []),
        [latest],
    )
    // Match on the project: the route segment may be a workspace id or an organization id.
    const currentGroup =
        groups.find((group) =>
            group.projects.some((project) => project.project_id === projectId),
        ) ?? groups.find((group) => group.projects.some((p) => p.workspace_id === workspaceId))
    const currentProject = currentGroup?.projects.find(
        (project) => project.project_id === projectId,
    )
    return {query, groups, currentGroup, currentProject}
}
