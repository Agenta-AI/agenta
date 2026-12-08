import {useEffect} from "react"

import {AutomationPaneSkeleton, useAutomationEditor} from "@agenta/automation-ui"
import {useT} from "@agenta/i18n"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import {useViewStack} from "@agenta/ui/view-stack"

import {automationView} from "../automations/automationView"

import {PaneNotice} from "./PaneNotice"
import {AutomationTabFailed} from "./states/AutomationTabFailed"

/** Opens the automation view as soon as the automation's kind is known. */
export const AutomationTabRoot = ({
    automationId,
    workspaceId,
    projectId,
}: {
    automationId: string
    workspaceId: string
    projectId: string
}) => {
    const t = useT(builderPageCatalog)
    const stack = useViewStack()
    const editor = useAutomationEditor(automationId)
    const kind = editor.automation?.kind
    // The automation view is the tab's only content: it opens once the kind is known, and again
    // when Done, Escape or the root crumb leaves it.
    const atRoot = stack.depth === 0
    useEffect(() => {
        if (kind && atRoot)
            void stack.open(
                automationView,
                {automationId, kind, workspaceId, projectId},
                {kind: "project"},
            )
        // stack is a new object on each change; atRoot is the dependency.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [automationId, kind, atRoot])
    if (editor.loadFailed) return <AutomationTabFailed onRetry={editor.retry} />
    if (editor.missing) return <PaneNotice>{t("builder.page.noAccess")}</PaneNotice>
    // The automation view's own skeleton, so the swap to the loaded view does not jump.
    if (!kind) return <AutomationPaneSkeleton />
    return null
}
