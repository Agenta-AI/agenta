import {useCallback, useEffect, useRef} from "react"

import {mcpReconnectTarget} from "@agenta/entities/mcpEndpoint"
import {
    parseGatewayTarget,
    useGatewayConnectFlow,
    type GatewayTarget,
} from "@agenta/entity-ui/clientTools"
import {mcpConnectView} from "@agenta/entity-ui/mcpEndpoint"
import {providerAddView} from "@agenta/entity-ui/secretProvider"
import {richText, useT} from "@agenta/i18n"
import connectionDockCatalog from "@agenta/i18n/catalogs/chat.connectionDock"
import type {SettleClientTool} from "@agenta/shared/clientTools"
import {LIFT} from "@agenta/ui/styles"
import {Spinner} from "@agenta/ui/ui"
import {useViewOpener} from "@agenta/ui/view-stack"

import type {ClientToolOutputHandler} from "../../clientTools/ClientToolPart"
import type {ClientToolMeta} from "../../skin"
import {useAccessFooter} from "../access"
import {DockShell, type DockAction} from "../DockShell"
import {useDockSlot, useSettleAnswer} from "../slot"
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
    const answer = useSettleAnswer(meta, settle)
    const send = useCallback(
        (output: Record<string, unknown>) =>
            answer(output, {
                outcome:
                    output.connected === true
                        ? t(llm ? "chat.connectionDock.added" : "chat.connectionDock.connected")
                        : t(
                              llm
                                  ? "chat.connectionDock.notAdded"
                                  : "chat.connectionDock.notConnected",
                          ),
            }),
        [answer, t, llm],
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

    // The flow asks once per press; the view answers with the connection, or that the person left.
    const opener = useViewOpener()
    const latest = useRef({flow, open: opener.open})
    latest.current = {flow, open: opener.open}
    const {connectingEndpoint, connectingProvider} = flow
    useEffect(() => {
        if (!connectingProvider) return
        const left = () => latest.current.flow.onProviderClosed()
        void latest.current
            .open(
                providerAddView,
                {
                    request: {
                        onSaved: () => latest.current.flow.onProviderSaved(),
                        onLeft: left,
                    },
                },
                {kind: "project"},
            )
            .then((opened) => (opened ? undefined : left()))
    }, [connectingProvider])
    useEffect(() => {
        const reconnect = mcpReconnectTarget(connectingEndpoint)
        if (!reconnect) return
        const left = () => latest.current.flow.onMcpDialogClosed()
        void latest.current
            .open(
                mcpConnectView,
                {
                    reconnect,
                    onConnected: () => latest.current.flow.onMcpConnectSuccess(),
                    onLeft: left,
                },
                {kind: "project"},
            )
            .then((opened) => (opened ? undefined : left()))
    }, [connectingEndpoint])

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

    const failedOutput = slot.failure ? lastOutput.current : null
    const primary: DockAction = failedOutput
        ? {
              label: t("chat.connectionDock.tryAgain"),
              role: "primary",
              onPress: () => void send(failedOutput),
          }
        : {
              label: llm
                  ? t("chat.connectionDock.addKey", {
                        name,
                    })
                  : t("chat.connectionDock.connect"),
              role: "primary",
              onPress: flow.runConnect,
          }

    const footer = useAccessFooter(access, failedOutput ? [primary] : [skipAction, primary])

    if (footer.lock || !canAddKeys) {
        return (
            <DockShell
                {...header}
                lock={
                    footer.lock ?? {
                        line: t(
                            llm ? "chat.connectionDock.keyLocked" : "chat.connectionDock.locked",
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

    let {footerStart, actions = []} = footer
    if (footer.canAnswer && connecting) {
        footerStart = (
            <>
                <Spinner size="small" />
                <span className={LIFT.meta}>
                    {t(llm ? "chat.connectionDock.keyWaiting" : "chat.connectionDock.mcpWaiting")}
                </span>
            </>
        )
        actions = []
    }

    return (
        <>
            <DockShell {...header} footerStart={footerStart} actions={actions}>
                {body}
            </DockShell>
            {opener.dialog}
        </>
    )
}
