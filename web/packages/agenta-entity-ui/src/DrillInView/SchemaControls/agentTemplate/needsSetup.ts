/**
 * Maps the server's needs-setup requirements onto the config rows. Pure: no hooks, no JSX.
 */
import type {AgentRequirementItem} from "@agenta/entities/workflow"

import {needsSetupLabel, needsSetupReasonText} from "./needsSetupText"
import type {ItemRowStatus} from "./statusBadge"

/** The row status for an item that needs setup: the tag, and the reason on a second line. */
export const needsSetupStatus = (req: AgentRequirementItem): ItemRowStatus => ({
    tone: "incomplete",
    label: needsSetupLabel(),
    reason: needsSetupReasonText(req.reason) ?? undefined,
    needsSetup: true,
})

/** An item's status with its requirement: one that cannot be read comes first, then the setup. */
export const withRequirement = (
    status: ItemRowStatus | undefined,
    req: AgentRequirementItem | undefined,
): ItemRowStatus | undefined =>
    status?.tone === "invalid" || !req ? status : needsSetupStatus(req)
