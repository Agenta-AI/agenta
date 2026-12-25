import type {MutableRefObject} from "react"

import type {PageViewStackGuardApi} from "../agent-pages/PageViewStackGuard"

import {AutomationTabRoot, type AutomationTabState} from "./AutomationTabRoot"
import {PaneViewStack} from "./PaneViewStack"

export const AutomationTabContent = ({
    automationId,
    guardRef,
    workspaceId,
    projectId,
    onState,
}: {
    automationId: string
    guardRef: MutableRefObject<PageViewStackGuardApi | null>
    workspaceId: string
    projectId: string
    onState: (state: AutomationTabState) => void
}) => (
    <PaneViewStack rootView projectId={projectId} guardRef={guardRef}>
        <AutomationTabRoot
            automationId={automationId}
            workspaceId={workspaceId}
            projectId={projectId}
            onState={onState}
        />
    </PaneViewStack>
)
