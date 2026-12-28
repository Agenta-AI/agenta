import {useEffect, useRef} from "react"

import {composerPrefillRequestAtom} from "@agenta/shared/state"
import {useAtomValue} from "jotai"

import {useStartBlankSession} from "./useStartBlankSession"

/**
 * "Create with AI" where the agent has no chat to write in: opens a new session of the agent,
 * whose composer takes the prompt (`useComposerPrefill`). Only a request made on this screen
 * counts, so a session that opens with one never opens another.
 */
export const usePrefillInNewSession = ({
    agentId,
    base,
    enabled = true,
}: {
    agentId: string | null
    /** `/w/:workspace/p/:project` */
    base: string
    enabled?: boolean
}) => {
    const request = useAtomValue(composerPrefillRequestAtom)
    const seen = useRef(request)
    const startSession = useStartBlankSession(base)
    useEffect(() => {
        if (request === seen.current) return
        seen.current = request
        if (request && enabled && agentId) startSession(agentId)
    }, [request, enabled, agentId, startSession])
}
