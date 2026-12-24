import {useState, type ReactNode} from "react"

import type {SidebarScope} from "@agenta/navigation"
import {RightPaneHost} from "@agenta/ui/pane"
import {useAtomValue} from "jotai"
import dynamic from "next/dynamic"

import {PANE_FEATURES} from "../agent-layout/paneFeatures"
import {useAgentSidebarSync} from "../agent-sidebar/useAgentSidebarSync"
import {useCanonicalProjectRoute} from "../context/useCanonicalProjectRoute"
import {RegistrationOfferGate} from "../onboarding/RegistrationOfferGate"

import {useTrackLastNonSettingsPath} from "./lastNonSettingsPath"
import {MobileCommandPalette} from "./MobileCommandPalette"
import {NavRail} from "./NavRail"
import {useTrackLastMainRailPath} from "./railScope"
import {editSidebarOpenAtom} from "./sidebarSections"

/** Opens from the More menu, so its code loads on first use. */
const EditSidebarDialog = dynamic(
    () => import("./EditSidebarDialog").then((m) => m.EditSidebarDialog),
    {ssr: false},
)

/**
 * The viewport-aware app frame: a persistent sidebar at lg+ beside the screen, nothing below
 * lg (where screens carry the NavDrawer hamburger in their own headers). Screens wrap their
 * ScreenScaffold in this — the scaffold's `h-dvh` column becomes the flex-1 main pane.
 *
 * `scope` replaces the main nav (settings); inside an app `useRailScope` picks the app menu.
 */
export const AppShell = ({
    workspaceId,
    projectId,
    scope,
    children,
}: {
    workspaceId: string
    projectId: string
    scope?: SidebarScope
    children: ReactNode
}) => {
    useTrackLastNonSettingsPath()
    useTrackLastMainRailPath()
    // Here, not per rail mount: the drawer and the docked rail share one choice.
    useAgentSidebarSync(projectId)
    useCanonicalProjectRoute()
    // Mounted from the first open on, so the dialog can play its close animation.
    const editSidebarOpen = useAtomValue(editSidebarOpenAtom)
    const [editSidebarUsed, setEditSidebarUsed] = useState(false)
    if (editSidebarOpen && !editSidebarUsed) setEditSidebarUsed(true)

    return (
        <div className="flex h-[calc(var(--ag-viewport-height,100dvh)-var(--ag-top-bars-h,0px))]">
            <NavRail workspaceId={workspaceId} projectId={projectId} scope={scope} />
            <main className="min-w-0 flex-1">
                {/* The right pane's slot (LAYOUT-04): any page or component fills it with <RightPane>. */}
                <RightPaneHost features={PANE_FEATURES.rightPane}>{children}</RightPaneHost>
            </main>
            <MobileCommandPalette projectURL={`/w/${workspaceId}/p/${projectId}`} />
            <RegistrationOfferGate projectId={projectId} />
            {editSidebarUsed ? (
                <EditSidebarDialog projectURL={`/w/${workspaceId}/p/${projectId}`} />
            ) : null}
        </div>
    )
}
