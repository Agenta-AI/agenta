/**
 * The timeline row of a `request_connection` call for a gateway target (a model provider or an
 * MCP server). It only marks the call: the provider-key dock above the composer acts on it.
 */
import {useT} from "@agenta/i18n"
import clientToolsCatalog from "@agenta/i18n/catalogs/entityUi.clientTools"
import {isInteractionEndedOutput, type ClientToolWidgetProps} from "@agenta/shared/clientTools"

import {useConnectFocus} from "./connectFocus"
import {RequestRow} from "./RequestRow"
import {gatewayTargetLabel, type GatewayTarget} from "./useGatewayConnectFlow"

const isConnected = (output: unknown): boolean =>
    typeof output === "object" &&
    output !== null &&
    "connected" in output &&
    output.connected === true

const GatewayConnectToolWidget = ({
    target,
    meta,
}: ClientToolWidgetProps & {target: GatewayTarget}) => {
    const t = useT(clientToolsCatalog)
    const showDock = useConnectFocus(meta.toolCallId)
    const label = gatewayTargetLabel(target)

    if (!meta.settled)
        return (
            <RequestRow
                words={t("entityUi.clientTools.waitingToConnect", {label})}
                action={
                    showDock
                        ? {label: t("entityUi.clientTools.show"), onClick: showDock}
                        : undefined
                }
            />
        )
    if (isInteractionEndedOutput(meta.output))
        return (
            <RequestRow tone="muted" words={t("entityUi.clientTools.labelRequestEnded", {label})} />
        )
    return (
        <RequestRow
            words={t(
                isConnected(meta.output)
                    ? "entityUi.clientTools.labelConnected"
                    : "entityUi.clientTools.notConnected",
                {label},
            )}
        />
    )
}

export default GatewayConnectToolWidget
