/**
 * Maps the server's needs-setup requirements onto the config rows. Pure: no hooks, no JSX.
 */
import type {AgentRequirementItem} from "@agenta/entities/workflow"

import type {ItemRowStatus} from "./ItemRow"
import {needsSetupAction, needsSetupLabel, needsSetupReasonText} from "./needsSetupText"

/** The item names something the project does not have, or that is turned off: pick or connect one. */
export const needsReplacement = (req: AgentRequirementItem | undefined): boolean =>
    req?.reason === "not_found" || req?.reason === "turned_off"

/** The row status for an item that needs setup: the reason on a second line, and the fix. */
export const needsSetupStatus = (req: AgentRequirementItem): ItemRowStatus => ({
    tone: "incomplete",
    label: needsSetupLabel(),
    reason: needsSetupReasonText(req.reason) ?? undefined,
    action: needsSetupAction(req.reason),
    needsSetup: true,
})
