import {useEffect, useState, type ReactNode} from "react"

import Router from "next/router"

import {BUILDER_CHAT_PARAM, readBuilderChatParam} from "../builder/builderChatParam"
import {startBlankSession} from "../chat/useStartBlankSession"

/** Forwards an in-app agent link to a blank playground session while the overview is off. */
export const AgentPlaygroundRedirect = ({
    base,
    agentId,
    fallback,
}: {
    base: string
    agentId: string
    /** Shown when the forward fails, so the route never stays blank. */
    fallback: ReactNode
}) => {
    const [failed, setFailed] = useState(false)
    useEffect(() => {
        const onError = () => setFailed(true)
        Router.events.on("routeChangeError", onError)
        // The builder chat a new browser tab opens on goes along (`withBuilderChat`).
        const chatId = readBuilderChatParam()
        startBlankSession(
            base,
            agentId,
            "replace",
            chatId ? `${BUILDER_CHAT_PARAM}=${encodeURIComponent(chatId)}` : "",
        )
        return () => Router.events.off("routeChangeError", onError)
    }, [agentId, base])
    return failed ? fallback : null
}
