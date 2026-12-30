import {atom} from "jotai"

// ---------------------------------------------------------------------------
// Delivery drawer state: one delivery, opened from a session row ("View delivery").
// An automation's run history is the run history view of `@agenta/automation-ui`.
// ---------------------------------------------------------------------------

export interface ExactDeliveryDrawerState {
    mode: "exact-delivery"
    deliveryId: string
}
export type DeliveriesDrawerState = ExactDeliveryDrawerState
export const triggerDeliveriesDrawerAtom = atom<DeliveriesDrawerState | null>(null)
