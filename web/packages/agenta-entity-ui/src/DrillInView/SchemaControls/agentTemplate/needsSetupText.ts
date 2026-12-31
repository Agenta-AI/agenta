/**
 * The needs-setup words in the active language. `@agenta/entities/workflow` keeps only the reason
 * codes; the words live in the entityUi.needsSetup catalog.
 */
import type {AgentRequirementItem} from "@agenta/entities/workflow"
import {createT, type CatalogKey} from "@agenta/i18n"
import needsSetupCatalog from "@agenta/i18n/catalogs/entityUi.needsSetup"

const tNow = createT(needsSetupCatalog)

export const needsSetupLabel = (): string => tNow("entityUi.needsSetup.label")
export const agentNeedsSetupTitle = (): string => tNow("entityUi.needsSetup.agentTitle")
export const modelNeedsSetupMessage = (): string => tNow("entityUi.needsSetup.modelMessage")
export const modelSetupPlaceholder = (): string => tNow("entityUi.needsSetup.modelPlaceholder")

const REASON_KEYS: Record<string, CatalogKey<typeof needsSetupCatalog>> = {
    not_chosen: "entityUi.needsSetup.reasonNotChosen",
    not_found: "entityUi.needsSetup.reasonNotFound",
    not_shared: "entityUi.needsSetup.reasonNotShared",
    turned_off: "entityUi.needsSetup.reasonTurnedOff",
    // Also a sign-in that was started and never finished, so the words do not say "expired".
    needs_sign_in: "entityUi.needsSetup.reasonSignInNeeded",
    not_available: "entityUi.needsSetup.reasonNotAvailable",
}

/** The second line under the tag; null for a reason this client has no words for. */
export const needsSetupReasonText = (reason: string | null | undefined): string | null =>
    reason && Object.hasOwn(REASON_KEYS, reason) ? tNow(REASON_KEYS[reason]) : null

/** The row's button: sign in to what is there, or set up what is not. */
export const needsSetupAction = (reason: string): string =>
    tNow(
        reason === "needs_sign_in"
            ? "entityUi.needsSetup.actionReconnect"
            : "entityUi.needsSetup.actionSetUp",
    )

const ASK_KEYS: Record<string, CatalogKey<typeof needsSetupCatalog>> = {
    project_admin: "entityUi.needsSetup.askProjectAdmin",
    organization_admin: "entityUi.needsSetup.askOrganizationAdmin",
    agent_editor: "entityUi.needsSetup.askAgentEditor",
}

/**
 * Whom to ask, or null for a viewer who can fix it. The server also names the organization admin to
 * someone who can: a manager can share the secret, and an editor can pick another item.
 */
export const needsSetupAskText = ({
    reason,
    fix,
}: Pick<AgentRequirementItem, "reason" | "fix">): string | null => {
    const role = fix?.ask?.role
    if (!role || !Object.hasOwn(ASK_KEYS, role)) return null
    const canFix =
        reason === "needs_sign_in"
            ? fix.can_sign_in
            : fix.can_edit_agent || (reason === "not_shared" && fix.can_connect)
    return canFix ? null : tNow(ASK_KEYS[role])
}
