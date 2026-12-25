import type {OwnerKind} from "@agenta/shared/types"
import {ScopeSwitch, type ScopeLevel} from "@agenta/ui/composed"

/** Who owns a new secret or connection: the person or the project. */
export type ConnectionOwner = Exclude<OwnerKind, "organization">

/** The API's owner words as the levels a person reads. */
export const SCOPE_OF_OWNER = {
    user: "me",
    project: "project",
    organization: "organization",
} as const satisfies Record<OwnerKind, ScopeLevel>

/** "Who can use it" for a new secret or connection. */
export const OwnerScopeField = ({
    owners,
    value,
    onChange,
    notes,
    disabled,
}: {
    owners: readonly ConnectionOwner[]
    value: ConnectionOwner
    onChange: (next: ConnectionOwner) => void
    notes?: {me: string; project: string}
    disabled?: boolean
}) => (
    <ScopeSwitch
        value={SCOPE_OF_OWNER[value]}
        levels={owners.map((owner) => SCOPE_OF_OWNER[owner])}
        onChange={(next) => onChange(next === "me" ? "user" : "project")}
        notes={notes}
        disabled={disabled}
    />
)
