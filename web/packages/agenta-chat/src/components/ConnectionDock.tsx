/** The connect card for one parked `request_connection` call; the host stacks one card per call. */
import {useCallback, useEffect} from "react"

import {
    connectIntegrationKey,
    IntegrationTile,
    useConnectFlow,
    useIntegrationIdentity,
} from "@agenta/entity-ui/clientTools"
import {richText, useT} from "@agenta/i18n"
import chatConnectionDockCatalog from "@agenta/i18n/catalogs/chat.connectionDock"
import {isOverlayOpen} from "@agenta/shared/utils"
import {Button, Spinner} from "@agenta/ui/ui"

import type {ClientToolOutputHandler} from "../clientTools/ClientToolPart"
import type {ClientToolMeta, SettleClientTool} from "../skin"

const CARD_SURFACE = "rounded-lg border border-solid border-border-muted bg-background"

export interface ConnectionDockProps {
    /** The parked call this card asks about. */
    meta: ClientToolMeta
    /** Settle channel — hosts map this onto their `addToolOutput`. */
    onOutput: ClientToolOutputHandler
    /** Only the card in front takes Cmd/Ctrl+Enter and Escape. */
    shortcutsEnabled: boolean
    /** False while the dock stays open only to animate closed: the flow stops settling. */
    active?: boolean
    className?: string
}

/** One parked connection: the integration's Mark, the ask, and its actions. */
export const ConnectionDock = ({
    meta,
    onOutput,
    shortcutsEnabled,
    active = true,
    className = "",
}: ConnectionDockProps) => {
    const t = useT(chatConnectionDockCatalog)
    // Identity only — the header needs a name and a logo, not the OAuth flow.
    const {label, logo} = useIntegrationIdentity(connectIntegrationKey(meta))
    return (
        <div className={`${CARD_SURFACE} relative flex flex-col gap-2 p-3 ${className}`}>
            <div className="flex items-center gap-2">
                <IntegrationTile label={label} logo={logo} size={20} />
                <span className="text-label text-foreground">
                    {t("chat.connectionDock.agentWaiting")}
                </span>
            </div>
            <ConnectBody
                key={meta.toolCallId}
                meta={meta}
                label={label}
                onOutput={onOutput}
                active={active}
                shortcutsEnabled={shortcutsEnabled}
            />
        </div>
    )
}

/** How a connect card behind the stack names itself: its logo and integration name. */
export const ConnectionPeek = ({meta}: {meta: ClientToolMeta}) => {
    const {label, logo} = useIntegrationIdentity(connectIntegrationKey(meta))
    return (
        <>
            <IntegrationTile label={label} logo={logo} size={16} />
            <span className="truncate">{label}</span>
        </>
    )
}

/** The per-call half: the ask, the phase, the actions, and the flow that settles them. */
const ConnectBody = ({
    meta,
    label: fallbackLabel,
    onOutput,
    active,
    shortcutsEnabled,
}: {
    meta: ClientToolMeta
    label: string
    onOutput: ClientToolOutputHandler
    active: boolean
    shortcutsEnabled: boolean
}) => {
    // Same settle mapping as ClientToolPart — the dock is a second dispatch site for this part.
    const settle = useCallback<SettleClientTool>(
        (args) => {
            if ("errorText" in args) {
                return onOutput({
                    toolName: meta.toolName,
                    toolCallId: meta.toolCallId,
                    errorText: args.errorText,
                })
            } else {
                return onOutput({
                    toolName: meta.toolName,
                    toolCallId: meta.toolCallId,
                    output: args.output,
                })
            }
        },
        [onOutput, meta.toolName, meta.toolCallId],
    )
    const t = useT(chatConnectionDockCatalog)
    const {label, phase, errorText, modeResolving, runConnect, cancel, decline} = useConnectFlow(
        meta,
        settle,
        active,
    )
    const name = label || fallbackLabel

    // Same bindings as ApprovalCard, so one gesture answers whichever dock is asking: Cmd/Ctrl+Enter
    // commits (the modifier is required — a bare Enter must never open an OAuth popup) and Escape
    // backs out, settling as a decline or, mid-flow, cancelling the popup. Escape is ignored while
    // the user is typing so it can't fire from the composer. `shortcutsEnabled` is how approvals
    // win when both docks are open; `runConnect` re-checks its own guards, so a double-fire is
    // harmless. No dep array, matching ApprovalCard — every render re-binds with fresh closures.
    useEffect(() => {
        if (!active || !shortcutsEnabled) return
        const onKeyDown = (event: KeyboardEvent) => {
            const commit = (event.metaKey || event.ctrlKey) && event.key === "Enter"
            const back = event.key === "Escape" && !event.metaKey && !event.ctrlKey
            if (!commit && !back) return
            // Something on top owns the keyboard. Both halves are load-bearing: Radix cancels
            // Escape for a dialog, menu or popover but still lets it reach us, and it never
            // touches Cmd+Enter, which only the overlay check catches.
            if (event.defaultPrevented || isOverlayOpen()) return
            const target = event.target as HTMLElement | null
            const typing =
                !!target &&
                (target.tagName === "INPUT" ||
                    target.tagName === "TEXTAREA" ||
                    target.isContentEditable)
            if (back && typing) return
            event.preventDefault()
            if (back) return phase === "connecting" ? cancel() : decline()
            // Mid-flow the popup owns the outcome, and a disabled Connect must stay disabled.
            if (phase !== "connecting" && !modeResolving) runConnect(true)
        }
        window.addEventListener("keydown", onKeyDown)
        return () => window.removeEventListener("keydown", onKeyDown)
    })

    return (
        <>
            {phase === "connecting" ? (
                <div className="flex items-center gap-2">
                    <Spinner aria-hidden className="size-3.5 text-muted-foreground" />
                    <span className="text-meta text-muted-foreground">
                        {t("chat.connectionDock.connecting", {name})}
                    </span>
                </div>
            ) : phase === "error" || errorText ? (
                <span className="text-meta text-destructive" title={errorText ?? undefined}>
                    {errorText ?? t("chat.connectionDock.connectionFailed")}
                </span>
            ) : (
                <span className="text-meta text-muted-foreground">
                    {richText(t("chat.connectionDock.connectPrompt", {name}), {
                        name: (text) => <span className="font-medium text-foreground">{text}</span>,
                    })}
                </span>
            )}

            {/* `-mt-1` tightens only the ask→actions gap; the header keeps the column's full gap. */}
            <div className="-mt-1 flex items-center justify-end gap-1">
                {phase === "connecting" ? (
                    <Button variant="outline" onClick={cancel}>
                        {t("chat.connectionDock.cancel")}
                    </Button>
                ) : (
                    <>
                        <Button
                            variant="ghost"
                            className="text-muted-foreground"
                            onClick={decline}
                            disabled={Boolean(errorText)}
                        >
                            {t("chat.connectionDock.notNow")}
                        </Button>
                        {/* Disabled, not spinning: `modeResolving` is true on every mount while the
                            catalog lookup runs, and a spinner there reads as "already connecting". */}
                        <Button
                            disabled={modeResolving}
                            title={modeResolving ? t("chat.connectionDock.checkingHow") : undefined}
                            onClick={() => runConnect(true)}
                        >
                            {phase === "error" || errorText
                                ? t("chat.connectionDock.retry")
                                : t("chat.connectionDock.connect")}
                        </Button>
                    </>
                )}
            </div>
        </>
    )
}
