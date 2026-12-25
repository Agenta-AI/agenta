import {useMemo} from "react"

import {useDrillInUI} from "@agenta/editor/drill-in"
import {useT} from "@agenta/i18n"
import addSubagentCatalog from "@agenta/i18n/catalogs/entityUi.addSubagent"
import {useViewTitle, type ViewProps} from "@agenta/ui/view-stack"

import {ConnectedAddSubagentList} from "../ConnectedSubagents"
import {
    addSubagentReference,
    buildSubagentReference,
    savedSubagentSlugs,
    toolsOf,
} from "../subagentReference"
import {useAgentConfigWriter} from "../useAgentConfigWriter"
import {useSubagentRemoval} from "../useSubagentRemoval"

import type {SubagentAddViewParams} from "./subagentAddView"

const SubagentAddViewBody = ({target}: ViewProps<SubagentAddViewParams>) => {
    const t = useT(addSubagentCatalog)
    useViewTitle(t("entityUi.addSubagent.addSubagents"))
    const {workflowReference} = useDrillInUI()
    const targetRevisionId = target.kind === "agent_draft" ? target.revisionId : ""
    const {agent, revisionId, update} = useAgentConfigWriter(targetRevisionId)
    const removeSubagent = useSubagentRemoval(targetRevisionId)
    // What the list marks as added, read from the saved tools rather than the list's state.
    const savedSlugs = useMemo(() => savedSubagentSlugs(toolsOf(agent)), [agent])
    if (!workflowReference?.enabled) return null
    return (
        <ConnectedAddSubagentList
            bridge={workflowReference}
            revisionId={revisionId}
            savedSlugs={savedSlugs}
            onAdd={async ({id: slug}) => {
                const reference = await buildSubagentReference(workflowReference, slug)
                // Applies to the configuration as it is now, so a slow schema read never replaces
                // edits made meanwhile.
                return update((current) => ({
                    ...current,
                    tools: addSubagentReference(toolsOf(current), reference),
                }))
            }}
            onRemove={({id: slug, name}) => removeSubagent({kind: "slug", slug}, name)}
        />
    )
}

export default SubagentAddViewBody
