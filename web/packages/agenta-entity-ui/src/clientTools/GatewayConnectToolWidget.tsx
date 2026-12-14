/**
 * The transcript row of a `request_connection` call for a gateway target (a model provider or an
 * MCP server). It only marks the call: the provider-key dock above the composer acts on it.
 */
import {useT} from "@agenta/i18n"
import clientToolsCatalog from "@agenta/i18n/catalogs/entityUi.clientTools"
import {
    isInteractionEndedOutput,
    type ClientToolWidgetProps as ClientToolHandlerProps,
} from "@agenta/shared/clientTools"
import {Button} from "@agenta/ui/ui"
import {CheckCircle, Plugs, Warning} from "@phosphor-icons/react"

import {ChipRow} from "./ChipRow"
import {useConnectFocus} from "./connectFocus"
import {gatewayTargetLabel, type GatewayTarget} from "./useGatewayConnectFlow"

const GatewayConnectToolWidget = ({
    target,
    meta,
    bare = false,
}: ClientToolHandlerProps & {target: GatewayTarget}) => {
    const t = useT(clientToolsCatalog)
    const jumpToDock = useConnectFocus(meta.toolCallId)
    const label = gatewayTargetLabel(target)

    if (meta.settled) {
        if (isInteractionEndedOutput(meta.output)) {
            return (
                <ChipRow icon={bare ? null : <Plugs size={13} className="text-muted-foreground" />}>
                    <span className="truncate text-meta text-muted-foreground">
                        {t("entityUi.clientTools.connectionRequestEnded")}
                    </span>
                </ChipRow>
            )
        }
        if ((meta.output as {connected?: boolean} | undefined)?.connected === true) {
            return (
                <ChipRow
                    icon={
                        bare ? null : (
                            <CheckCircle size={13} weight="fill" className="text-success" />
                        )
                    }
                >
                    <span className="truncate text-meta text-foreground">
                        {t("entityUi.clientTools.labelConnected", {label})}
                    </span>
                </ChipRow>
            )
        }
        return (
            <ChipRow
                icon={bare ? null : <Warning size={13} weight="fill" className="text-warning" />}
            >
                <span className="truncate text-meta text-muted-foreground">
                    {t("entityUi.clientTools.connectionNotCompleted")}
                </span>
            </ChipRow>
        )
    }

    const text =
        target.plane === "llm"
            ? t("entityUi.clientTools.connectLabelModelProvider", {label})
            : t("entityUi.clientTools.connectLabelMcpServer", {label})
    return (
        <ChipRow icon={bare ? null : <Plugs size={13} className="text-muted-foreground" />}>
            {jumpToDock ? (
                <Button
                    variant="link"
                    onClick={jumpToDock}
                    className="h-auto min-w-0 justify-start truncate p-0 text-meta font-normal leading-[inherit] text-foreground no-underline hover:underline"
                >
                    {text}
                </Button>
            ) : (
                <span className="truncate text-meta text-foreground">{text}</span>
            )}
        </ChipRow>
    )
}

export default GatewayConnectToolWidget
