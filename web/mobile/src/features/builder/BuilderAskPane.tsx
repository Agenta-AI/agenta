import {useCallback, useState} from "react"

import {useT} from "@agenta/i18n"
import builderAskCatalog from "@agenta/i18n/catalogs/builder.ask"
import {COMPACT_WINDOW_QUERY, useWindowMatch} from "@agenta/ui/hooks"
import {RightPane} from "@agenta/ui/pane"
import dynamic from "next/dynamic"

import type {BuilderSubject} from "./pageContext"
import {BuilderChatLoading} from "./states/BuilderChatLoading"
import {useBuilderSplitMenu} from "./useBuilderSplitMenu"

// No builder code loads on a page until Ask Builder opens it.
const BuilderPanel = dynamic(() => import("./BuilderPanel").then((m) => m.BuilderPanel), {
    ssr: false,
    loading: () => <BuilderChatLoading />,
})

/** The Builder in the layout's right pane (LAYOUT-04), under the pane's bar. */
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
    const [full, setFull] = useState(false)
    // Every close resets it, also one the page makes (another pane, another subject).
    if (!open && full) setFull(false)
    // Stable, so the memoized panel renders only for its own changes.
    const close = useCallback(() => onOpenChange(false), [onOpenChange])
    const [pageHref, setPageHref] = useState<string | null>(null)
    const menu = useBuilderSplitMenu(pageHref)
    return (
        <RightPane
            open={open}
            onOpenChange={onOpenChange}
            full={{on: full, onChange: setFull, menu}}
            title={t("builder.ask.pane")}
            // On a phone the chat draws the one header.
            header={compact ? false : undefined}
            // The composer takes the focus itself once it shows (FORM-03).
            focusOnOpen={false}
        >
            <BuilderPanel
                subject={subject}
                workspaceId={workspaceId}
                projectId={projectId}
                onClose={close}
                onPageHref={setPageHref}
                phone={compact}
                autoFocus={autoFocus}
            />
        </RightPane>
    )
}
