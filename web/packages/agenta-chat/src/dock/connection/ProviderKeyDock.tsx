import {useCallback, useEffect, useRef, type ReactNode} from "react"

import {mcpReconnectTarget} from "@agenta/entities/mcpEndpoint"
import {providerConnectionsAtom} from "@agenta/entities/secret"
import {
    parseGatewayTarget,
    useGatewayConnectFlow,
    type GatewayTarget,
} from "@agenta/entity-ui/clientTools"
import {McpConnectJourney} from "@agenta/entity-ui/mcpEndpoint"
import {ProviderDrawer} from "@agenta/entity-ui/secretProvider"
import {richText, useT} from "@agenta/i18n"
import connectionDockCatalog from "@agenta/i18n/catalogs/chat.connectionDock"
import type {SettleClientTool} from "@agenta/shared/clientTools"
import {Spinner} from "@agenta/ui/ui"
import {useAtomValue} from "jotai"

import type {ClientToolOutputHandler} from "../../clientTools/ClientToolPart"
import type {ClientToolMeta} from "../../skin"
import {DockShell, type DockAction} from "../DockShell"
import {useDockSlot} from "../slot"
import type {DockAccess} from "../types"

import {TargetMark, targetName} from "./marks"

export interface ProviderKeyDockProps {
    meta: ClientToolMeta
    settle: ClientToolOutputHandler
    /** The viewer has edit_secret. */
    canAddKeys: boolean
    access: DockAccess
}

/** The dock for a gateway target: a model provider's key, or an MCP server the agent needs. */
export const ProviderKeyDock = (props: ProviderKeyDockProps) => {
    const target = parseGatewayTarget(props.meta.input)
    return target ? <ProviderKeyDockBody {...props} target={target} /> : null
}

const ProviderKeyDockBody = ({
    meta,
    settle,
    canAddKeys,
    access,
    target,
}: ProviderKeyDockProps & {target: GatewayTarget}) => {
    const t = useT(connectionDockCatalog)
    const slot = useDockSlot()
    const name = targetName(target)
    const llm = target.plane === "llm"

    // The flow answers once; a failed answer keeps its output so Try again sends it again.
    const lastOutput = useRef<Record<string, unknown> | null>(null)
    const send = useCallback(
        (output: Record<string, unknown>) =>
            slot.answer(
                () => settle({toolName: meta.toolName, toolCallId: meta.toolCallId, output}),
                {
                    outcome:
                        output.connected === true
                            ? t(llm ? "chat.connectionDock.added" : "chat.connectionDock.connected")
                            : t(
                                  llm
                                      ? "chat.connectionDock.notAdded"
                                      : "chat.connectionDock.notConnected",
                              ),
                },
            ),
        [slot, settle, meta.toolName, meta.toolCallId, t, llm],
    )
    const answerFlow = useCallback<SettleClientTool>(
        (args) => {
            if (!("output" in args)) return
            lastOutput.current = args.output
            return send(args.output)
        },
        [send],
    )
    const flow = useGatewayConnectFlow(target, meta, answerFlow)
    const connections = useAtomValue(providerConnectionsAtom)

    const connecting = flow.phase === "connecting"
    useEffect(() => {
        slot.setActivity(connecting ? t("chat.connectionDock.keyActivity") : null)
    }, [connecting, slot, t])

    const header = {
        mark: <TargetMark target={target} />,
        title: name,
        meta: t(llm ? "chat.connectionDock.metaProvider" : "chat.connectionDock.metaMcp"),
    }
    const body = (
        <p className="m-0 [text-wrap:pretty]">
            {richText(
                t(llm ? "chat.connectionDock.keyBody" : "chat.connectionDock.mcpBody", {name}),
                {
                    name: (text) => <span className="font-medium">{text}</span>,
                },
            )}
        </p>
    )
    const skipAction: DockAction = {
        label: t("chat.connectionDock.skip"),
        role: "dismiss",
        variant: "ghost",
        onPress: flow.decline,
    }

    if (access.kind === "read-only" || !canAddKeys) {
        return (
            <DockShell
                {...header}
                lock={
                    access.kind === "read-only"
                        ? {line: access.line}
                        : {
                              line: t(
                                  llm
                                      ? "chat.connectionDock.keyLocked"
                                      : "chat.connectionDock.locked",
                                  {name},
                              ),
                              action: skipAction,
                          }
                }
            >
                {body}
            </DockShell>
        )
    }

    const failedOutput = slot.failure ? lastOutput.current : null
    const primary: DockAction = failedOutput
        ? {
              label: t("chat.connectionDock.tryAgain"),
              role: "primary",
              onPress: () => void send(failedOutput),
          }
        : {
              label: t(llm ? "chat.connectionDock.addKey" : "chat.connectionDock.connectApp", {
                  name,
              }),
              role: "primary",
              onPress: flow.runConnect,
          }

    let footerStart: ReactNode = null
    let actions: DockAction[] = failedOutput ? [primary] : [skipAction, primary]
    if (access.kind === "checking") {
        footerStart = (
            <>
                <Spinner size="small" />
                {t("chat.connectionDock.checkingAccess")}
            </>
        )
        actions = actions.map((action) => ({...action, disabled: true}))
    } else if (access.kind === "unknown") {
        footerStart = t("chat.connectionDock.accessUnknown")
        actions = [
            {label: t("chat.connectionDock.tryAgain"), role: "primary", onPress: access.retry},
        ]
    } else if (connecting) {
        footerStart = (
            <>
                <Spinner size="small" />
                {t(llm ? "chat.connectionDock.keyWaiting" : "chat.connectionDock.mcpWaiting")}
            </>
        )
        actions = []
    }

    return (
        <>
            <DockShell {...header} footerStart={footerStart} actions={actions}>
                {body}
            </DockShell>
            {llm ? (
                <ProviderDrawer
                    open={flow.providerDrawerOpen}
                    onClose={flow.onProviderClosed}
                    context="playground"
                    connections={connections}
                    onSaved={flow.onProviderSaved}
                />
            ) : (
                <McpConnectJourney
                    open={!!flow.connectingEndpoint?.id}
                    onClose={flow.onMcpDialogClosed}
                    reconnect={mcpReconnectTarget(flow.connectingEndpoint)}
                    onConnected={flow.onMcpConnectSuccess}
                />
            )}
        </>
    )
}
