import type {ReactNode} from "react"

import {betaDeveloperModeActiveAtom, classicModeEnabledAtom} from "@agenta/shared/state"
import {useAtomValue} from "jotai"

import {PageNotFound} from "@/components/PageNotFound"

import {DeveloperModeRequired} from "./DeveloperModeRequired"
import {useDeveloperViewEnabled} from "./developerViewAccess"
import {DEVELOPER_VIEWS} from "./developerViews"

/**
 * Wraps a developer view's route page: the view when this user may open it (any of the views,
 * for a list), a "turn on Developer Mode" screen while Developer Mode is off, the app's "not
 * found" page otherwise, and nothing while the signed-in user is still unknown.
 * `betaOnly` routes exist only in beta developer mode.
 */
export const DeveloperViewGate = ({
    viewId,
    betaOnly = false,
    children,
}: {
    viewId: string | readonly string[]
    betaOnly?: boolean
    children: ReactNode
}) => {
    const enabled = useDeveloperViewEnabled(viewId)
    const beta = useAtomValue(betaDeveloperModeActiveAtom)
    const developerMode = useAtomValue(classicModeEnabledAtom)
    if (enabled === null) return null
    if (enabled && (beta || !betaOnly)) return children
    // Developer Mode would open a view that exists; an unknown id stays "not found".
    const ids: readonly string[] = typeof viewId === "string" ? [viewId] : viewId
    const known = DEVELOPER_VIEWS.some((view) => ids.includes(view.id))
    return !developerMode && known ? <DeveloperModeRequired /> : <PageNotFound />
}
