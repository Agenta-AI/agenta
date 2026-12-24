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

/** Apps whose logo is a black glyph: it turns light on the dark tile, as the board draws it. */
const INK_LOGOS = new Set(["github", "openai"])

/** An app's Mark: its logo at half the tile, as the board draws it, else the connections icon. */
export const AppMark = ({
    logo,
    app,
    size = 24,
    pulse = false,
}: {
    logo: string | null
    /** The app's key (`github`), to light up a black logo in dark mode. */
    app?: string
    size?: MarkSize
    pulse?: boolean
}) => {
    const [broken, setBroken] = useState(false)
    return (
        <IconTile size={size} aria-hidden className={cn(pulse && "ag-pulse")}>
            {logo && !broken ? (
                <img
                    src={logo}
                    alt=""
                    className={cn(
                        "object-contain",
                        size === 24 ? "size-3" : "size-2",
                        app && INK_LOGOS.has(app.toLowerCase()) && "dark:invert",
                    )}
                    onError={() => setBroken(true)}
                />
            ) : (
                <PlugsConnected />
            )}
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
