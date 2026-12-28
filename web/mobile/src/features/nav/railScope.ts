import {useEffect, useMemo, useRef} from "react"

import type {SidebarScope} from "@agenta/navigation/sidebar"
import {betaDeveloperModeActiveAtom} from "@agenta/shared/state"
import {atom, useAtomValue, useSetAtom} from "jotai"
import {unwrap} from "jotai/utils"
import {useRouter} from "next/router"

import {isBuilderRoute} from "../agent-sidebar/agentSidebarRoute"
import {useSelectedSidebar} from "../agent-sidebar/selectedSidebar"
import {isNestedSettingsNavEnabled} from "../settings/nestedNav"
import {createAgentScope} from "../sidebar/agentScope"
import {createBuilderScope} from "../sidebar/builderScope"
import {createMainScope} from "../sidebar/mainScope"
import {createSettingsScope} from "../sidebar/settingsScope"

import {appScopeAppId, lastMainRailPathAtom} from "./appRoute"
import {isSettingsPath} from "./lastNonSettingsPath"

/** Which sidebar a page shows. */
type RailTarget =
    | {kind: "main"}
    | {kind: "settings"}
    | {kind: "builder"}
    | {kind: "agent"; agentId: string}
    | {kind: "app"; appId: string}

// Only a page of an app loads its sidebar. A load that fails leaves the main one in place.
const appScopeModuleAtom = unwrap(atom(() => import("../sidebar/appScope").catch(() => undefined)))
const NOT_NEEDED = atom(undefined)

/** The page decides on Settings and an app; between, this tab's own choice does. */
const useRailTarget = (): RailTarget => {
    const {pathname, query} = useRouter()
    const developerMode = useAtomValue(betaDeveloperModeActiveAtom)
    const selected = useSelectedSidebar()
    if (isSettingsPath(pathname) && !isNestedSettingsNavEnabled()) return {kind: "settings"}
    if (selected.kind === "builder" && isBuilderRoute(pathname)) return {kind: "builder"}
    if (selected.kind === "agent") return {kind: "agent", agentId: selected.agentId}
    const appId = developerMode ? appScopeAppId(pathname, query) : null
    return appId ? {kind: "app", appId} : {kind: "main"}
}

/** The sidebar of the page on screen, for the docked sidebar and the drawer. */
export const useRailScope = (workspaceId: string, projectId: string): SidebarScope => {
    const target = useRailTarget()
    const {kind} = target
    const entityId =
        target.kind === "agent" ? target.agentId : target.kind === "app" ? target.appId : ""
    const appModule = useAtomValue(kind === "app" ? appScopeModuleAtom : NOT_NEEDED)
    return useMemo(() => {
        switch (kind) {
            case "settings":
                return createSettingsScope(workspaceId, projectId)
            case "builder":
                return createBuilderScope(workspaceId, projectId)
            case "agent":
                return createAgentScope(workspaceId, projectId, entityId)
            case "app":
                return (
                    appModule?.createAppScope(workspaceId, projectId, entityId) ??
                    createMainScope(workspaceId, projectId)
                )
            case "main":
                return createMainScope(workspaceId, projectId)
            default: {
                const unknown: never = kind
                return unknown
            }
        }
    }, [appModule, entityId, kind, projectId, workspaceId])
}

/** Records the last page of the main sidebar, where the way back from an app goes. */
export const useTrackLastMainRailPath = () => {
    const {asPath} = useRouter()
    const setLastPath = useSetAtom(lastMainRailPathAtom)
    const isApp = useRailTarget().kind === "app"
    useEffect(() => {
        if (!isApp && !isSettingsPath(asPath)) setLastPath(asPath)
    }, [asPath, isApp, setLastPath])
}

/** The sidebar on screen before this one. Each screen mounts its own, so it lives out here. */
let lastScopeId: string | null = null

/** The side a sidebar slides in from: inward from the end, back to the main one from the start. */
export const useSidebarEnterFrom = (scopeId: string): "start" | "end" | undefined => {
    const shown = useRef<{id: string; from: "start" | "end" | undefined} | null>(null)
    if (shown.current?.id !== scopeId) {
        const changed = lastScopeId !== null && lastScopeId !== scopeId
        const from =
            changed && scopeId === "main"
                ? "start"
                : changed && lastScopeId === "main"
                  ? "end"
                  : undefined
        shown.current = {id: scopeId, from}
    }
    useEffect(() => {
        lastScopeId = scopeId
    }, [scopeId])
    return shown.current.from
}
