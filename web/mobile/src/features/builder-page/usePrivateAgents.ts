import {useMemo} from "react"

import {agentSharingQueryAtomFamily} from "@agenta/entities/sharing"
import {atom, useAtomValue} from "jotai"

/** Which of these agents only the reader can see. A tab says so in its tooltip. */
export const usePrivateAgents = (agentIds: readonly string[]): ReadonlySet<string> => {
    const key = agentIds.join(",")
    const privateAgents = useMemo(() => {
        const ids = key ? key.split(",") : []
        return atom(
            (get) =>
                new Set(
                    ids.filter(
                        (id) =>
                            get(agentSharingQueryAtomFamily(id)).data?.sharing.policy.visibility ===
                            "private",
                    ),
                ),
        )
    }, [key])
    return useAtomValue(privateAgents)
}
