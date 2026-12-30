import {useState} from "react"

import {
    findCustomMcpEndpoint,
    mcpEndpointsQueryAtom,
    mcpReconnectTarget,
    refreshMcpEndpointsAtom,
} from "@agenta/entities/mcpEndpoint"
import {mcpConnectView, mcpFixView} from "@agenta/entity-ui/mcpEndpoint"
import {useT} from "@agenta/i18n"
import chatTranscriptCatalog from "@agenta/i18n/catalogs/chat.transcript"
import {CardRow} from "@agenta/ui/composed"
import {Button} from "@agenta/ui/ui"
import {RequestedView} from "@agenta/ui/view-stack"
import {HardDrives} from "@phosphor-icons/react"
import {useAtomValue, useSetAtom} from "jotai"

import type {McpServerNotice} from "../model"

import {useTranscriptHost} from "./host"

/** The servers that did not join the run: one card a turn, however many there are. */
export const McpNoticeCard = ({notices}: {notices: readonly McpServerNotice[]}) => {
    const t = useT(chatTranscriptCatalog)
    const {fixesMcpServers} = useTranscriptHost()
    const endpoints = useAtomValue(mcpEndpointsQueryAtom).data
    const refreshEndpoints = useSetAtom(refreshMcpEndpointsAtom)
    const [fixing, setFixing] = useState(false)

    const servers = [...new Map(notices.map((notice) => [notice.serverName, notice])).values()]
    const [only] = servers
    if (!only) return null
    const one = servers.length === 1
    const endpoint = one ? findCustomMcpEndpoint(endpoints, only.slug ?? undefined) : undefined
    const name = endpoint?.name || only.serverName
    const ownSignIn = one && only.needsOwnSignIn
    // One lapsed project sign-in is fixed at once; anything else opens the list with a fix per server.
    const signIn =
        one && only.needsAuthorization && !ownSignIn && endpoint?.id && endpoint.slug
            ? endpoint
            : null
    const title = !one
        ? t("chat.transcript.mcpMany", {count: servers.length})
        : ownSignIn
          ? t("chat.transcript.mcpOwnSignIn", {name})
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
                    fixesMcpServers ? (
                        <Button
                            variant="ghost"
                            size="sm"
                            className="-ml-2"
                            onClick={() => setFixing(true)}
                        >
                            {t(ownSignIn ? "chat.transcript.signIn" : "chat.transcript.reconnect")}
                        </Button>
                    ) : null
                }
            />
            {!fixing ? null : signIn ? (
                <RequestedView
                    request={{
                        view: mcpConnectView,
                        params: {
                            reconnect: mcpReconnectTarget(signIn),
                            onConnected: () => void refreshEndpoints(),
                        },
                        target: {kind: "project"},
                    }}
                    onClosed={() => setFixing(false)}
                />
            ) : (
                <RequestedView
                    request={{
                        view: mcpFixView,
                        params: {
                            servers: servers.map(({serverName, ...server}) => ({
                                name: serverName,
                                ...server,
                            })),
                        },
                        target: {kind: "project"},
                    }}
                    onClosed={() => setFixing(false)}
                />
            )}
        </>
    )
}
