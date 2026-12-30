import {useState} from "react"

import {
    findCustomMcpEndpoint,
    getMcpConnectionStatus,
    listMcpTools,
    mcpEndpointsQueryAtom,
    mcpReconnectTarget,
    recordMcpEndpointCheck,
    refreshMcpEndpointsAtom,
} from "@agenta/entities/mcpEndpoint"
import {useT} from "@agenta/i18n"
import mcpViewsCatalog from "@agenta/i18n/catalogs/entityUi.mcpViews"
import needsSetupCatalog from "@agenta/i18n/catalogs/entityUi.needsSetup"
import {projectIdAtom} from "@agenta/shared/state"
import {LoadingButton} from "@agenta/ui/composed"
import {useViewTitle, type ViewNav, type ViewProps} from "@agenta/ui/view-stack"
import {useAtomValue, useSetAtom} from "jotai"

import {YourSignInLine} from "../accounts/McpAccountBlock"

import {mcpConnectView} from "./mcpConnectView"
import type {McpFixViewParams, McpServerToFix} from "./mcpFixView"

type Check = "none" | "running" | "failed" | "passed"

const ServerRow = ({server, push}: {server: McpServerToFix; push: ViewNav["push"]}) => {
    const t = useT(mcpViewsCatalog, needsSetupCatalog)
    const projectId = useAtomValue(projectIdAtom)
    const endpoints = useAtomValue(mcpEndpointsQueryAtom)
    const refresh = useSetAtom(refreshMcpEndpointsAtom)
    const [check, setCheck] = useState<Check>("none")
    // A sign-in made here settles what the run reported.
    const [reconnected, setReconnected] = useState(false)

    const endpoint = findCustomMcpEndpoint(endpoints.data, server.slug ?? server.name)
    const target = mcpReconnectTarget(endpoint)
    const onConnected = () => {
        setReconnected(true)
        void refresh()
    }
    const tryAgain = async () => {
        if (!target) return
        setCheck("running")
        const ok = await listMcpTools(target.slug, projectId ?? undefined).then(
            () => true,
            () => false,
        )
        await recordMcpEndpointCheck(target.id, {ok}, projectId ?? undefined)
        setCheck(ok ? "passed" : "failed")
        void refresh()
    }

    const name = endpoint?.name || server.name

    // The project's sign-in does not help here, so the row holds the viewer's own.
    if (server.needsOwnSignIn && endpoint && endpoint.user_sign_in !== undefined) {
        return (
            <li className="flex flex-col gap-2 px-4 py-2.5">
                <span className="truncate text-label text-foreground">{name}</span>
                <YourSignInLine endpoint={endpoint} name={name} />
            </li>
        )
    }

    const signedOut =
        endpoint && (server.needsAuthorization || getMcpConnectionStatus(endpoint) !== "connected")
    const fix = reconnected
        ? {reason: t("entityUi.mcpViews.fixConnected"), action: null}
        : !target
          ? {
                reason: t("entityUi.mcpViews.fixNotSetUp"),
                action: {
                    label: t("entityUi.needsSetup.actionSetUp"),
                    run: () => void push?.(mcpConnectView, {onConnected}, {kind: "project"}),
                },
            }
          : signedOut
            ? {
                  reason: t("entityUi.needsSetup.reasonSignInNeeded"),
                  action: server.needsOwnSignIn
                      ? null
                      : {
                            label: t("entityUi.needsSetup.actionReconnect"),
                            run: () =>
                                void push?.(
                                    mcpConnectView,
                                    {reconnect: target, onConnected},
                                    {kind: "project"},
                                ),
                        },
              }
            : check === "passed"
              ? {reason: t("entityUi.mcpViews.fixConnected"), action: null}
              : {
                    reason: t("entityUi.mcpViews.fixDidNotConnect"),
                    action: {
                        label: t("entityUi.mcpViews.fixTryAgain"),
                        run: () => void tryAgain(),
                    },
                }

    return (
        <li className="flex min-h-11.5 items-center gap-3 px-4 py-1.5">
            <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-label text-foreground">{name}</span>
                <span role="status" className="text-meta text-muted-foreground">
                    {fix.reason}
                </span>
            </span>
            {fix.action && !endpoints.isPending ? (
                <LoadingButton
                    variant="ghost"
                    size="sm"
                    loading={check === "running"}
                    onClick={fix.action.run}
                >
                    {fix.action.label}
                </LoadingButton>
            ) : null}
        </li>
    )
}

const McpFixViewBody = ({params, nav}: ViewProps<McpFixViewParams>) => {
    const t = useT(mcpViewsCatalog)
    useViewTitle(t("entityUi.mcpViews.fixTitle"))
    return (
        <ul className="m-0 flex list-none flex-col p-0 py-1">
            {params.servers.map((server) => (
                <ServerRow key={server.name} server={server} push={nav.push} />
            ))}
        </ul>
    )
}

export default McpFixViewBody
