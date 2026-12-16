/**
 * The timeline row of a `request_connection` call for an app. While the call waits, the connection
 * dock above the composer acts; once settled, a failed one can run the sign-in again, so the
 * agent's next ask finds the connection.
 */
import {useT} from "@agenta/i18n"
import clientToolsCatalog from "@agenta/i18n/catalogs/entityUi.clientTools"
import type {ClientToolWidgetProps} from "@agenta/shared/clientTools"

import {useConnectFocus} from "./connectFocus"
import {DEFERRED_SENTINEL, isDeferredByRunner} from "./deferred"
import {RequestRow} from "./RequestRow"
import {GENERIC_CONNECT_ERROR, useConnectFlow, type ConnectOutput} from "./useConnectFlow"

/** Reasons that are outcomes, not failures. */
const DECLINED = new Set(["declined", "cancelled"])

const ConnectToolWidget = ({meta}: ClientToolWidgetProps) => {
    const t = useT(clientToolsCatalog)
    const {label, phase, problem, modeResolving, runConnect, cancel} = useConnectFlow(meta)
    const showDock = useConnectFocus(meta.toolCallId)
    const part = meta.part as {state?: unknown; errorText?: unknown}

    if (phase === "connecting")
        return (
            <RequestRow
                words={t("entityUi.clientTools.connectingLabel", {label})}
                action={{label: t("entityUi.clientTools.cancel"), onClick: cancel}}
            />
        )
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

    const output = (meta.output ?? {}) as ConnectOutput
    if (phase === "connected" || output.connected === true)
        return <RequestRow words={t("entityUi.clientTools.labelConnected", {label})} />
    // The agent asks again next turn: a retry here would race it.
    if (isDeferredByRunner(part))
        return (
            <RequestRow
                tone="muted"
                words={t("entityUi.clientTools.connectingLabelNext", {label})}
            />
        )

    const ended = typeof part.errorText === "string" ? part.errorText : undefined
    const reason = output.reason ?? (ended?.startsWith(DEFERRED_SENTINEL) ? undefined : ended)
    const declined = !problem && reason !== undefined && DECLINED.has(reason)
    const detail =
        (problem?.kind === "failed" ? problem.detail : undefined) ??
        (reason && reason !== GENERIC_CONNECT_ERROR && reason !== "timeout" ? reason : undefined)
    return (
        <RequestRow
            tone={declined ? "default" : "danger"}
            words={
                declined
                    ? t("entityUi.clientTools.notConnected", {label})
                    : detail && !DECLINED.has(detail)
                      ? t("entityUi.clientTools.couldNotConnectReason", {label, reason: detail})
                      : t("entityUi.clientTools.couldNotConnect", {label})
            }
            action={{
                label: t("entityUi.clientTools.retry"),
                onClick: () => void runConnect(),
                disabled: modeResolving,
            }}
        />
    )
}

export default ConnectToolWidget
