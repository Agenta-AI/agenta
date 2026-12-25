import {useEffect, useRef, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import automationsScreensCatalog from "@agenta/i18n/catalogs/automations.screens"
import {PanePage, PaneToastProvider} from "@agenta/ui/pane"
import {useIsPhone} from "@agenta/ui/phone"
import {useViewStack, type ViewStack} from "@agenta/ui/view-stack"

import {PANE_FEATURES} from "../agent-layout/paneFeatures"
import type {PageViewStackGuardApi} from "../agent-pages/PageViewStackGuard"
import {usePublishPageDraft} from "../builder/pageDraft"
import {PaneViewStack} from "../builder-page/PaneViewStack"
import {useBindProjectContext} from "../context/useBindProjectContext"
import {PageLayout} from "../page-layout/PageLayout"

/** A page that is one view: a saved automation, or a new one. Leaving the view leaves the page. */
export const AutomationPage = ({
    workspaceId,
    projectId,
    documentContext,
    actions,
    open,
    onLeave,
}: {
    workspaceId: string
    projectId: string
    /** The automation's name, for the browser tab. */
    documentContext?: string
    actions?: ReactNode
    open: (stack: ViewStack) => void
    onLeave: () => void
}) => {
    useBindProjectContext(projectId)
    const t = useT(automationsScreensCatalog)
    const phone = useIsPhone()
    const guard = useRef<PageViewStackGuardApi | null>(null)
    const title = t("automations.screens.pageTitle")
    return (
        <PaneToastProvider>
            <PageLayout
                workspaceId={workspaceId}
                projectId={projectId}
                width="md"
                title={title}
                documentContext={documentContext}
                // Below lg the view's own path is the heading.
                headClassName="max-lg:hidden"
                actions={actions}
                fillBody
                paneToasts
            >
                {/* The view's own inset sits on the page column's line. */}
                <div className="-mx-3 flex min-h-0 flex-1 flex-col">
                    <PanePage phone={phone} features={PANE_FEATURES.agentPage}>
                        <PaneViewStack rootTitle={title} projectId={projectId} guardRef={guard}>
                            <PageView open={open} onLeave={onLeave} />
                        </PaneViewStack>
                    </PanePage>
                </div>
            </PageLayout>
        </PaneToastProvider>
    )
}

const PageView = ({open, onLeave}: {open: (stack: ViewStack) => void; onLeave: () => void}) => {
    const stack = useViewStack()
    usePublishPageDraft(stack.dirty)
    const phase = useRef<"start" | "opening" | "open" | "left">("start")
    const latest = useRef({open, onLeave})
    latest.current = {open, onLeave}
    useEffect(() => {
        if (stack.depth > 0) phase.current = "open"
        else if (phase.current === "start") {
            phase.current = "opening"
            latest.current.open(stack)
        } else if (phase.current === "open") {
            phase.current = "left"
            latest.current.onLeave()
        }
        // The stack is a new object on each change; its depth is what counts.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [stack.depth])
    return null
}
