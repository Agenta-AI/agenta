import {useEffect, useRef} from "react"

import {
    invalidateTriggerSchedules,
    invalidateTriggerSubscriptions,
} from "@agenta/entities/gatewayTrigger"
import {invalidateAgentCommittedRevisionCache} from "@agenta/entities/workflow"
import {requestLatestVersionCheck} from "@agenta/playground/state"
import {getHostQueryClient} from "@agenta/shared/api"
import {invalidateSkillsListCache} from "@agenta/skills/state"
import type {UIMessage} from "ai"

import {takeChangedItems, takeCommittedAgentIds} from "./builderCommits"

/**
 * When a builder in this conversation saves a new version of an agent, clear that agent's
 * latest-revision caches and ask its open sessions to run the latest-version check (design D7).
 * Each session then adopts the version or offers "Update to vN" by its own rule. No server event.
 * A changed skill or automation refreshes the lists and pages that show it.
 * The conversation is mounted per session, so the calls seen here belong to one session.
 */
export const useBuilderCommitChecks = (messages: UIMessage[]) => {
    const seenRef = useRef<Set<string>>(new Set())
    useEffect(() => {
        for (const agentId of takeCommittedAgentIds(messages, seenRef.current)) {
            invalidateAgentCommittedRevisionCache(agentId)
            requestLatestVersionCheck(agentId)
        }
        for (const kind of takeChangedItems(messages, seenRef.current)) {
            if (kind === "skill") {
                invalidateSkillsListCache()
                void getHostQueryClient().invalidateQueries({queryKey: ["skills", "revisions"]})
            } else {
                invalidateTriggerSchedules()
                invalidateTriggerSubscriptions()
            }
        }
    }, [messages])
}
