import type {AgentSharingState} from "@agenta/entities/sharing"
import {useT} from "@agenta/i18n"
import sharingCatalog from "@agenta/i18n/catalogs/entityUi.sharing"
import {personName, type SharingPerson} from "@agenta/sessions-ui/sharing"

/** Who the reader is to this agent, and whether anyone owns it. */
export type Ownership =
    | {kind: "mine"; ownerId: string}
    | {kind: "someone-else"; ownerName: string}
    | {kind: "none"; canTake: boolean}
    | {kind: "left"; ownerName: string; canTake: boolean}

/** The owner as the texts name them: an owner who is not in the roster keeps their id. */
export const ownerNameOf = (state: AgentSharingState, owner: SharingPerson | null): string =>
    personName(owner) || state.policy.owner_user_id || ""

export const ownershipOf = (state: AgentSharingState, owner: SharingPerson | null): Ownership => {
    const ownerId = state.policy.owner_user_id
    const canTake = state.can_take_ownership
    if (!ownerId) return {kind: "none", canTake}
    const ownerName = ownerNameOf(state, owner)
    if (!state.owner_is_active) return {kind: "left", ownerName, canTake}
    return state.my_role === "owner" ? {kind: "mine", ownerId} : {kind: "someone-else", ownerName}
}

/** Why the agent has no owner; null while it has one. */
export const useNoOwnerText = (ownership: Ownership): string | null => {
    const t = useT(sharingCatalog)
    if (ownership.kind === "none") return t("entityUi.sharing.noOwner")
    if (ownership.kind !== "left") return null
    return ownership.canTake
        ? t("entityUi.sharing.ownerLeft", {owner: ownership.ownerName})
        : t("entityUi.sharing.ownerLeftAskAdmin", {owner: ownership.ownerName})
}
