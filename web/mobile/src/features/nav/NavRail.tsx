import {sidebarCollapsedAtom} from "@agenta/navigation"
import {SidebarShell} from "@agenta/navigation-ui/sidebar"
import {useRouter} from "next/router"

import {DeleteSessionDialog} from "../sidebar/DeleteSessionDialog"

import {useRailScope, useSidebarEnterFrom} from "./railScope"

/** The sidebar beside the page. A narrower window has it in the drawer (`NavDrawer`). */
export const NavRail = ({workspaceId, projectId}: {workspaceId: string; projectId: string}) => {
    const scope = useRailScope(workspaceId, projectId)
    const {asPath} = useRouter()
    const enterFrom = useSidebarEnterFrom(scope.id)
    return (
        <>
            <div className="hidden shrink-0 lg:block">
                {/* Two sidebars call different hooks, so the shell mounts again between them. */}
                <SidebarShell
                    key={scope.id}
                    surface="docked"
                    collapsedAtom={sidebarCollapsedAtom}
                    path={asPath}
                    scope={scope}
                    enterFrom={enterFrom}
                />
            </div>
            <DeleteSessionDialog
                projectId={projectId}
                projectURL={`/w/${workspaceId}/p/${projectId}`}
            />
        </>
    )
}
