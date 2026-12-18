/**
 * The transcript row of a `request_connection` call for an app. While the call is parked it only
 * marks it (the connection dock above the composer acts); once settled it shows the result, with
 * a Retry that runs the sign-in again so the agent's next ask finds the connection.
 */
import {useT} from "@agenta/i18n"
import clientToolsCatalog from "@agenta/i18n/catalogs/entityUi.clientTools"
import type {ClientToolWidgetProps as ClientToolHandlerProps} from "@agenta/shared/clientTools"
import {Button, Spinner} from "@agenta/ui/ui"
import {ArrowClockwise, Hourglass} from "@phosphor-icons/react"

import {ChipRow} from "./ChipRow"
import {useConnectFocus} from "./connectFocus"
import {DEFERRED_SENTINEL, isDeferredByRunner} from "./deferred"
import {IntegrationTile} from "./IntegrationTile"
import {GENERIC_CONNECT_ERROR, useConnectFlow, type ConnectOutput} from "./useConnectFlow"

/** Reasons that are outcomes, not failure messages. */
const KNOWN_CONNECT_REASONS = new Set(["declined", "cancelled", "timeout"])

/** A failure detail worth showing: not empty and not the generic fallback. */
const realFailureDetail = (text: unknown): string | undefined =>
    typeof text === "string" && text && text !== GENERIC_CONNECT_ERROR ? text : undefined

const ConnectToolWidget = ({meta, bare = false}: ClientToolHandlerProps) => {
    const t = useT(clientToolsCatalog)
    const {label, logo, phase, problem, modeResolving, runConnect, cancel} = useConnectFlow(meta)
    const jumpToDock = useConnectFocus(meta.toolCallId)
    const tile = bare ? null : <IntegrationTile label={label} logo={logo} size={16} />

    const partErrorText = (meta.part as {errorText?: unknown}).errorText
    const deferredByRunner = isDeferredByRunner(meta.part as {state?: unknown; errorText?: unknown})

    if (phase === "connecting") {
        return (
            <ChipRow icon={bare ? null : <Spinner aria-hidden className="size-3.5 text-primary" />}>
                <span className="text-meta text-foreground">
                    {t("entityUi.clientTools.connectingLabel", {label})}
                </span>
                <Button variant="ghost" size="sm" onClick={cancel} className="px-2">
                    {t("entityUi.clientTools.cancel")}
                </Button>
            </ChipRow>
        )
    }

    if (meta.settled) {
        const output = (meta.output ?? {}) as ConnectOutput
        if (phase === "connected" || output.connected === true) {
            return (
                <ChipRow icon={tile}>
                    <span className="truncate text-meta text-foreground">
                        {t("entityUi.clientTools.labelConnected", {label})}
                    </span>
                </ChipRow>
            )
        }
        // Deferred by the runner: the agent asks again next turn, so a Retry here would race it.
        if (deferredByRunner) {
            return (
                <ChipRow
                    icon={bare ? null : <Hourglass size={13} className="text-muted-foreground" />}
                >
                    <span className="text-meta text-muted-foreground">
                        {t("entityUi.clientTools.connectingLabelNext", {label})}
                    </span>
                </ChipRow>
            )
        }
        const reason =
            output.reason ??
            (typeof partErrorText === "string" && !partErrorText.startsWith(DEFERRED_SENTINEL)
                ? partErrorText
                : undefined)
        const retryDetail = problem?.kind === "failed" ? problem.detail : null
        const failureDetail =
            retryDetail ??
            (typeof reason === "string" && KNOWN_CONNECT_REASONS.has(reason)
                ? undefined
                : realFailureDetail(reason))
        return (
            <ChipRow icon={tile}>
                <span className="shrink-0 text-meta text-foreground">{label}</span>
                <span className="truncate text-meta text-foreground" title={failureDetail}>
                    {failureDetail ??
                        (reason === "declined" && !problem
                            ? t("entityUi.clientTools.notConnected")
                            : t("entityUi.clientTools.connectionFailedLower"))}
                </span>
                <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => void runConnect()}
                    disabled={modeResolving}
                    className="px-2"
                >
                    <ArrowClockwise size={13} />
                    {t("entityUi.clientTools.retry")}
                </Button>
            </ChipRow>
        )
    }

    // Parked: a passive marker; the link brings this call's dock to the front.
    return (
        <ChipRow icon={tile}>
            {jumpToDock ? (
                <button
                    type="button"
                    onClick={jumpToDock}
                    className="m-0 min-w-0 cursor-pointer truncate border-none bg-transparent p-0 text-left font-[inherit] text-meta leading-[inherit] text-foreground"
                >
                    {t("entityUi.clientTools.connectToLabelBelow", {label})}
                </button>
            ) : (
                <span className="truncate text-meta text-foreground">
                    {t("entityUi.clientTools.connectToLabelBelow", {label})}
                </span>
            )}
        </ChipRow>
    )
}

export default ConnectToolWidget
