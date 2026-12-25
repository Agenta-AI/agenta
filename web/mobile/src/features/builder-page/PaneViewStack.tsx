import type {MutableRefObject, ReactNode} from "react"

import {ViewStackHost} from "@agenta/ui/view-stack"

import {StackGuards} from "../agent-layout/StackGuards"
import {PageViewStackGuard, type PageViewStackGuardApi} from "../agent-pages/PageViewStackGuard"
import {DrillInBridgeProvider} from "../chat/DrillInBridgeProvider"

import {ReportPaneView} from "./ReportPaneView"

/**
 * A builder pane tab's view stack, with the same host parts as the session playground's
 * configuration pane (`AgentConfigHost`): its views look and behave the same here.
 */
export const PaneViewStack = ({
    rootTitle,
    projectId,
    guardRef,
    children,
}: {
    rootTitle: string
    projectId: string
    guardRef: MutableRefObject<PageViewStackGuardApi | null>
    children: ReactNode
}) => (
    <DrillInBridgeProvider projectId={projectId}>
        <ViewStackHost rootTitle={rootTitle}>
            <StackGuards />
            <PageViewStackGuard guardRef={guardRef} />
            <ReportPaneView />
            {children}
        </ViewStackHost>
    </DrillInBridgeProvider>
)
