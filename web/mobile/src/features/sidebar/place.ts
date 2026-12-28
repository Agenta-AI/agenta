/** The project a sidebar belongs to. */
export interface SidebarPlace {
    workspaceId: string
    projectId: string
    /** `/w/<workspace>/p/<project>` */
    projectURL: string
}

export const sidebarPlace = (workspaceId: string, projectId: string): SidebarPlace => ({
    workspaceId,
    projectId,
    projectURL: `/w/${workspaceId}/p/${projectId}`,
})
