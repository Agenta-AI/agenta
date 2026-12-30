import {useState, type ReactNode} from "react"

import {ScopeSwitch} from "@agenta/ui/composed"

import {useProviderOwners, type ProviderOwnerScope} from "./providerOwners"

/** Whose subscription the view signs in, and the switch that asks when the host offers several. */
export const useSubscriptionOwner = (): {owner: ProviderOwnerScope; picker: ReactNode} => {
    const owners = useProviderOwners()
    const [kind, setKind] = useState(owners[0].kind)
    return {
        owner: owners.find((candidate) => candidate.kind === kind) ?? owners[0],
        picker:
            owners.length > 1 ? (
                <ScopeSwitch
                    value={kind}
                    levels={owners.map((candidate) => candidate.kind)}
                    onChange={setKind}
                />
            ) : null,
    }
}
