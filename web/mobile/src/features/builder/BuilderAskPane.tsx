import {useT} from "@agenta/i18n"
import builderAskCatalog from "@agenta/i18n/catalogs/builder.ask"
import {RightPane} from "@agenta/ui/composed"
import {COMPACT_WINDOW_QUERY, useWindowMatch} from "@agenta/ui/hooks"
import dynamic from "next/dynamic"

import {ChatLoading} from "../chat/states/ChatStates"

import type {BuilderSubject} from "./pageContext"

// No builder code loads on a page until Ask Builder opens it.
const BuilderPanel = dynamic(() => import("./BuilderPanel").then((m) => m.BuilderPanel), {
    ssr: false,
    loading: ChatLoading,
})

/**
 * The Builder in the layout's right pane (LAYOUT-04, LAYOUT-06): docked beside the page on an
 * expanded window, an overlay on a medium one, a drill-in with Back on a compact one. The chat
 * draws its own header, so the pane's is off.
 */
export const BuilderAskPane = ({
    open,
    onOpenChange,
    subject,
    workspaceId,
    projectId,
    autoFocus = true,
}: {
    open: boolean
    onOpenChange: (open: boolean) => void
    /** Kept by value by the caller: a new object renders the chat again. */
    subject: BuilderSubject
    workspaceId: string
    projectId: string
    /** The composer takes the focus; false for a pane that opens with its page. */
    autoFocus?: boolean
}) => {
    const t = useT(builderAskCatalog)
    const compact = useWindowMatch(COMPACT_WINDOW_QUERY)
    return (
        <RightPane
            open={open}
            onOpenChange={onOpenChange}
            title={t("builder.ask.pane")}
            headless
            // The composer takes the focus itself once it shows (FORM-03).
            focusOnOpen={false}
        >
            <BuilderPanel
                subject={subject}
                workspaceId={workspaceId}
                projectId={projectId}
                onClose={() => onOpenChange(false)}
                phone={compact}
                autoFocus={autoFocus}
            />
        </RightPane>
    )
}
