import {useMemo, type MutableRefObject, type ReactNode} from "react"

import {useMediaQuery} from "@agenta/ui/hooks"
import {ViewStackHost} from "@agenta/ui/view-stack"

import {PanelChromeContext, PanelViewChrome} from "../agent-layout/PanelViewChrome"
import {StackGuards} from "../agent-layout/StackGuards"
import {PageViewStackGuard, type PageViewStackGuardApi} from "../agent-pages/PageViewStackGuard"
import {DrillInBridgeProvider} from "../chat/DrillInBridgeProvider"

/**
 * A builder pane tab's view stack, with the same chrome and host parts as the session
 * playground's configuration pane (`AgentConfigHost`): its views look and behave the same here.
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
}) => {
    // The builder page shows the pane full screen below 768 px, so its views take the phone chrome.
    const phone = useMediaQuery("(max-width: 767.98px)")
    const chrome = useMemo(() => ({phone}), [phone])
    return (
        <DrillInBridgeProvider projectId={projectId}>
            <PanelChromeContext.Provider value={chrome}>
                <ViewStackHost chrome={PanelViewChrome} rootTitle={rootTitle} phone={phone}>
                    <StackGuards />
                    <PageViewStackGuard guardRef={guardRef} />
                    {children}
                </ViewStackHost>
            </PanelChromeContext.Provider>
        </DrillInBridgeProvider>
    )
}
