import {useEffect} from "react"

import {useViewStack} from "@agenta/ui/view-stack"

import {useBuilderPane} from "./builderPaneContext"

/** Tells the builder page that a view covers the tab around it; on a phone the page then drops its bar. */
export const ReportPaneView = ({
    section = false,
    rootViews = 0,
}: {
    section?: boolean
    /** Views that are the tab's own root and cover nothing. */
    rootViews?: number
}) => {
    const report = useBuilderPane()?.onViewOpen
    const open = useViewStack().depth > rootViews || section
    useEffect(() => {
        report?.(open)
        return () => report?.(false)
    }, [open, report])
    return null
}
