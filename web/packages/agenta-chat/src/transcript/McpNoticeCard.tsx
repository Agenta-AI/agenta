import {useState} from "react"

import {
    findCustomMcpEndpoint,
    mcpEndpointsQueryAtom,
    mcpReconnectTarget,
    refreshMcpEndpointsAtom,
} from "@agenta/entities/mcpEndpoint"
import {McpConnectJourney} from "@agenta/entity-ui/mcpEndpoint"
import {useT} from "@agenta/i18n"
import chatTranscriptCatalog from "@agenta/i18n/catalogs/chat.transcript"
import {CardRow} from "@agenta/ui/composed"
import {Button} from "@agenta/ui/ui"
import {HardDrives} from "@phosphor-icons/react"
import {useAtomValue, useSetAtom} from "jotai"

import type {McpServerNotice} from "../model"

import {useTranscriptHost} from "./host"

/** The servers that did not join the run: one card a turn, however many there are. */
export const McpNoticeCard = ({notices}: {notices: readonly McpServerNotice[]}) => {
    const t = useT(chatTranscriptCatalog)
    const {onFixMcpServers} = useTranscriptHost()
    const endpoints = useAtomValue(mcpEndpointsQueryAtom).data
    const refreshEndpoints = useSetAtom(refreshMcpEndpointsAtom)
    const [connecting, setConnecting] = useState(false)

    const servers = [...new Map(notices.map((notice) => [notice.serverName, notice])).values()]
    const [only] = servers
    if (!only) return null
    const one = servers.length === 1
    const endpoint = one ? findCustomMcpEndpoint(endpoints, only.slug ?? undefined) : undefined
    const name = endpoint?.name || only.serverName
    // A lapsed sign-in is fixed here; anything else is fixed where the servers are listed.
    const signIn = one && only.needsAuthorization && endpoint?.id && endpoint.slug ? endpoint : null
    const reconnect = signIn ? () => setConnecting(true) : onFixMcpServers

    const title = !one
        ? t("chat.transcript.mcpMany", {count: servers.length})
        : t(only.needsAuthorization ? "chat.transcript.mcpSignIn" : "chat.transcript.mcpOne", {
              name,
          })
    return (
        <>
            <CardRow
                // Replayed, the notice is history: `status` waits for the reader's own work.
                role="status"
                icon={<HardDrives />}
                title={title}
                detail={t(one ? "chat.transcript.mcpOneDetail" : "chat.transcript.mcpManyDetail")}
                end={
                    reconnect ? (
                        <Button variant="ghost" size="sm" onClick={reconnect}>
                            {t("chat.transcript.reconnect")}
                        </Button>
                    ) : null
                }
            />
            {signIn && connecting ? (
                <McpConnectJourney
                    open
                    onClose={() => setConnecting(false)}
                    reconnect={mcpReconnectTarget(signIn)}
                    onConnected={() => {
                        setConnecting(false)
                        void refreshEndpoints()
                    }}
                />
            ) : null}
        </>
    )
}
