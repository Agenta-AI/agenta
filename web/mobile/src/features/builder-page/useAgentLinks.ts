import {useMemo} from "react"

import {projectIdAtom} from "@agenta/shared/state"
import {useAtomValue} from "jotai"

import {agentIdOfLink} from "./agentLink"
import {useBuilderPane} from "./builderPaneContext"
import {useOpenAgent} from "./openAgent"

/**
 * In a builder chat and on the builder page, a link to an agent of this project opens the agent
 * where the chat shows its agents, not in a new browser tab. Any other link stays the browser's.
 */
export const useAgentLinks = <T extends object>(resolver: T) => {
    const chatOpens = useOpenAgent()
    const paneOpens = useBuilderPane()?.openAgent
    const openAgent = chatOpens ?? paneOpens
    const projectId = useAtomValue(projectIdAtom)
    return useMemo(() => {
        if (!openAgent || !projectId) return resolver
        const openLink = (href: string) => {
            if (typeof window === "undefined") return null
            const id = agentIdOfLink(href, projectId, window.location.origin)
            return id ? () => void openAgent({id, name: ""}) : null
        }
        return {...resolver, openLink}
    }, [openAgent, projectId, resolver])
}
