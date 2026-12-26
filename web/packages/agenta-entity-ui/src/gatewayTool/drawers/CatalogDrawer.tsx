import {useEffect, useRef} from "react"

import {toolCatalogDrawerOpenAtom} from "@agenta/entities/gatewayTool"
import {useViewOpener} from "@agenta/ui/view-stack"
import {useAtom} from "jotai"

import {integrationAddView} from "../../DrillInView/SchemaControls/agentTemplate/views/integrationAddView"

/** The integration catalog of the project, in the page's pane; a page with no pane shows a dialog. */
export default function CatalogDrawer() {
    const [open, setOpen] = useAtom(toolCatalogDrawerOpenAtom)
    const opener = useViewOpener()
    const openView = useRef(opener.open)
    openView.current = opener.open
    useEffect(() => {
        if (!open) return
        // The atom stays set until the person leaves: the agent's connect request waits for that.
        const left = () => setOpen(false)
        void openView
            .current(integrationAddView, {onLeft: left}, {kind: "project"})
            .then((opened) => (opened ? undefined : left()))
    }, [open, setOpen])
    return opener.dialog
}
