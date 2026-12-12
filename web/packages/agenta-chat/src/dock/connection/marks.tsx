import {createElement, useState} from "react"

import {PROVIDER_LABELS} from "@agenta/entities/secret"
import {
    connectIntegrationKey,
    prettyIntegration,
    useIntegrationIdentity,
    type GatewayTarget,
} from "@agenta/entity-ui/clientTools"
import {providerIconFor} from "@agenta/entity-ui/secretProvider"
import {IconTile} from "@agenta/ui/composed"
import {cn} from "@agenta/ui/styles"
import {HardDrivesIcon, PlugsConnected} from "@phosphor-icons/react"

import type {ConnectRequest} from "../../clientTools/connectInteractions"

type MarkSize = 16 | 24

/** An app's Mark: its logo on a light plate, else the connections icon on a neutral tile. */
export const AppMark = ({
    logo,
    size = 24,
    pulse = false,
}: {
    logo: string | null
    size?: MarkSize
    pulse?: boolean
}) => {
    const [broken, setBroken] = useState(false)
    if (logo && !broken) {
        return (
            <span
                aria-hidden
                className={cn(
                    "inline-flex shrink-0 items-center justify-center overflow-hidden bg-white p-px ring-1 ring-inset ring-border-muted",
                    size === 24 ? "size-6 rounded-md" : "size-4 rounded-sm",
                    pulse && "ag-pulse",
                )}
            >
                <img
                    src={logo}
                    alt=""
                    className="size-full object-contain"
                    onError={() => setBroken(true)}
                />
            </span>
        )
    }
    return (
        <IconTile size={size} aria-hidden className={cn(pulse && "ag-pulse")}>
            <PlugsConnected />
        </IconTile>
    )
}

/** A gateway target's Mark: the provider's logo, or the MCP server icon. */
export const TargetMark = ({target, size = 24}: {target: GatewayTarget; size?: MarkSize}) => {
    const icon = target.plane === "llm" ? providerIconFor(target.name) : HardDrivesIcon
    return (
        <IconTile size={size} aria-hidden>
            {createElement(icon)}
        </IconTile>
    )
}

/** The name a gateway target shows: the provider's label, else its name as the agent spelled it. */
export const targetName = (target: GatewayTarget): string =>
    (target.plane === "llm" && PROVIDER_LABELS[target.name]) || target.name

/** The name a connection dock shows before its catalog entry loads (for the host's stack entry). */
export const connectRequestName = (request: ConnectRequest): string =>
    request.kind === "provider-key"
        ? targetName(request.target)
        : prettyIntegration(connectIntegrationKey(request.meta))

const AppRequestMark = ({request, size}: {request: ConnectRequest; size: MarkSize}) => {
    const {logo} = useIntegrationIdentity(connectIntegrationKey(request.meta))
    return <AppMark logo={logo} size={size} />
}

/** The Mark of a connection request, for its dock's edge in the stack. */
export const ConnectRequestMark = ({
    request,
    size = 16,
}: {
    request: ConnectRequest
    size?: MarkSize
}) =>
    request.kind === "provider-key" ? (
        <TargetMark target={request.target} size={size} />
    ) : (
        <AppRequestMark request={request} size={size} />
    )
