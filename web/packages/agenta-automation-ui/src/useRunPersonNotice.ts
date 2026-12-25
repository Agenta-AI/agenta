import {useMemo} from "react"

import {hasUserItems} from "@agenta/entities/accountChoice"
import {
    retrievedWorkflowRevisionFamilyKey,
    retrievedWorkflowRevisionQueryAtomFamily,
    workflowLatestRevisionQueryAtomFamily,
} from "@agenta/entities/workflow"
import {userAtom} from "@agenta/shared/state"
import {useAtomValue} from "jotai"

import type {Automation} from "./automationModel"
import {
    automationRevisionRefs,
    saveChangesRunPerson,
    type PrincipalRefLike,
} from "./runPersonNotice"

/**
 * Whether saving makes the viewer the person this automation runs as, with an agent that uses each
 * person's own accounts. False while the agent's read is pending. Inert without an automation.
 */
export const useRunPersonNotice = (
    automation: Automation | null,
    draftAgentId: string | null,
    dirty: boolean,
): boolean => {
    const viewer = useAtomValue(userAtom)
    const principal = (automation?.raw as {principal?: PrincipalRefLike | null} | undefined)
        ?.principal
    const changes = Boolean(automation) && dirty && saveChangesRunPerson(principal, viewer?.id)
    // A rebind saves the variant of the agent's newest revision; the draft reads the same query.
    const rebinding = Boolean(draftAgentId && draftAgentId !== automation?.agentId)
    const latest = useAtomValue(
        workflowLatestRevisionQueryAtomFamily(changes && rebinding ? (draftAgentId ?? "") : ""),
    )
    const rebindVariantId = latest.data?.workflow_variant_id ?? null
    const refsKey = useMemo(
        () =>
            changes && automation
                ? retrievedWorkflowRevisionFamilyKey(
                      automationRevisionRefs(automation, draftAgentId, rebindVariantId),
                  )
                : "",
        [automation, changes, draftAgentId, rebindVariantId],
    )
    const revision = useAtomValue(retrievedWorkflowRevisionQueryAtomFamily(refsKey)).data
    return changes && Boolean(revision && hasUserItems(revision.parameters?.agent))
}
