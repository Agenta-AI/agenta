import type {MutableRefObject, ReactNode} from "react"

import {ViewStackHost} from "@agenta/ui/view-stack"

import {StackGuards} from "../agent-layout/StackGuards"
import {PageViewStackGuard, type PageViewStackGuardApi} from "../agent-pages/PageViewStackGuard"
import {usePageAskActions} from "../builder/pageAsk"
import {DrillInBridgeProvider} from "../chat/DrillInBridgeProvider"

import {ReportPaneView} from "./ReportPaneView"

/**
 * A builder pane tab's view stack, with the same host parts as the session playground's
 * configuration pane (`AgentConfigHost`): its views look and behave the same here.
 */
export const PaneViewStack = ({
    rootTitle,
    rootView,
    projectId,
    guardRef,
    children,
}: {
    /** Absent with `rootView`: the path starts at that view. */
    rootTitle?: string
    /** See `ViewStackHost`: the tab has no list under its first view. */
    rootView?: boolean
    projectId: string
    guardRef: MutableRefObject<PageViewStackGuardApi | null>
    children: ReactNode
}) => (
    <DrillInBridgeProvider projectId={projectId}>
        <ViewStackHost rootTitle={rootTitle} rootView={rootView} hostActions={usePageAskActions()}>
            <StackGuards />
            <PageViewStackGuard guardRef={guardRef} />
            <ReportPaneView rootViews={rootView ? 1 : 0} />
            {children}
        </ViewStackHost>
    </DrillInBridgeProvider>
)
