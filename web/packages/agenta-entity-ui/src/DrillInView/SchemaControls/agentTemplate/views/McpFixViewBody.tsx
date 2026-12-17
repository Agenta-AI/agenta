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
import {projectIdAtom} from "@agenta/shared/state"
import {Button, Spinner} from "@agenta/ui/ui"
import {useViewTitle, type ViewNav, type ViewProps} from "@agenta/ui/view-stack"
import {useAtomValue, useSetAtom} from "jotai"

import {mcpConnectView} from "./mcpConnectView"
import type {McpFixViewParams, McpServerToFix} from "./mcpFixView"

type Check = "none" | "running" | "failed" | "passed"

const ServerRow = ({server, push}: {server: McpServerToFix; push: ViewNav["push"]}) => {
    const t = useT(mcpViewsCatalog)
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

    const signedOut =
        endpoint && (server.needsAuthorization || getMcpConnectionStatus(endpoint) !== "connected")
    const fix = reconnected
        ? {reason: t("entityUi.mcpViews.fixConnected"), action: null}
        : !target
          ? {
                reason: t("entityUi.mcpViews.fixNotSetUp"),
                action: {
                    label: t("entityUi.mcpViews.fixSetUp"),
                    run: () => void push?.(mcpConnectView, {onConnected}, {kind: "project"}),
                },
            }
          : signedOut
            ? {
                  reason: t("entityUi.mcpViews.fixSignInExpired"),
                  action: {
                      label: t("entityUi.mcpViews.fixReconnect"),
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
                <span className="truncate text-label text-foreground">
                    {endpoint?.name || server.name}
                </span>
                <span role="status" className="text-meta text-muted-foreground">
                    {fix.reason}
                </span>
            </span>
            {fix.action && !endpoints.isPending ? (
                <Button
                    variant="ghost"
                    size="sm"
                    aria-busy={check === "running"}
                    disabled={check === "running"}
                    onClick={fix.action.run}
                >
                    {check === "running" ? <Spinner aria-hidden /> : null}
                    {fix.action.label}
                </Button>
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
