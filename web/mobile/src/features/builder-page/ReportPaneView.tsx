import {useEffect} from "react"

import {useViewStack} from "@agenta/ui/view-stack"

import {useBuilderPane} from "./builderPaneContext"

/** Tells the builder page that a view covers the tab around it; on a phone the page then drops its bar. */
export const ReportPaneView = ({section = false}: {section?: boolean}) => {
    const report = useBuilderPane()?.onViewOpen
    const open = useViewStack().depth > 0 || section
    useEffect(() => {
        report?.(open)
        return () => report?.(false)
    }, [open, report])
    return null
}
