import {useState} from "react"

import {
    findCustomMcpEndpoint,
    getMcpConnectionStatus,
    listMcpTools,
    mcpEndpointsQueryAtom,
    mcpReconnectTarget,
    recordMcpEndpointCheck,
    refreshMcpEndpointsAtom,
    type MCPEndpoint,
} from "@agenta/entities/mcpEndpoint"
import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import mcpViewsCatalog from "@agenta/i18n/catalogs/entityUi.mcpViews"
import needsSetupCatalog from "@agenta/i18n/catalogs/entityUi.needsSetup"
import {projectIdAtom} from "@agenta/shared/state"
import {McpServerMark} from "@agenta/ui/agent-icon"
import {ListGroup, ListRow, type ListRowEnd} from "@agenta/ui/composed"
import {PaneBody, usePaneAnnounce} from "@agenta/ui/pane"
import {useViewTitle, type ViewNav, type ViewProps} from "@agenta/ui/view-stack"
import {CircleNotchIcon} from "@phosphor-icons/react"
import {useAtomValue, useSetAtom} from "jotai"

import {MCP_STATUS_FIX} from "../../../../mcpEndpoint/mcpStatusFix"
import {McpOwnSignIn} from "../accounts/McpAccountBlock"

import {mcpConnectView} from "./mcpConnectView"
import type {McpFixViewParams, McpServerToFix} from "./mcpFixView"

const ServerRow = ({server, push}: {server: McpServerToFix; push: ViewNav["push"]}) => {
    const t = useT(mcpViewsCatalog, needsSetupCatalog, commonCatalog)
    const projectId = useAtomValue(projectIdAtom)
    const endpoints = useAtomValue(mcpEndpointsQueryAtom)
    const refresh = useSetAtom(refreshMcpEndpointsAtom)
    // "fixed": a sign-in or a check made here settles what the run reported.
    const [check, setCheck] = useState<"none" | "running" | "fixed">("none")

    const announce = usePaneAnnounce()

    const endpoint = findCustomMcpEndpoint(endpoints.data, server.slug ?? server.name)
    const name = endpoint?.name || server.name
    const target = mcpReconnectTarget(endpoint)
    const connect = () =>
        void push?.(
            mcpConnectView,
            {
                reconnect: target,
                onConnected: () => {
                    setCheck("fixed")
                    void refresh()
                },
            },
            {kind: "project"},
        )
    const tryAgain = async () => {
        if (!target) return
        setCheck("running")
        announce(t("entityUi.mcpViews.connecting"))
        const ok = await listMcpTools(target.slug, projectId ?? undefined).then(
            () => true,
            () => false,
        )
        setCheck(ok ? "fixed" : "none")
        announce(`${name}: ${t(ok ? "common.connected" : "entityUi.mcpViews.fixDidNotConnect")}`)
        // Only the row in settings reads the record; the answer above holds without it.
        await recordMcpEndpointCheck(target.id, {ok}, projectId ?? undefined).catch(() => undefined)
        void refresh()
    }

    const end = (): ListRowEnd | undefined => {
        if (check === "fixed") return {kind: "value", text: t("common.connected")}
        if (check === "running")
            return {
                kind: "action",
                label: t("common.retry"),
                onSelect: () => undefined,
                disabledReason: t("entityUi.mcpViews.connecting"),
                badge: {
                    kind: "status",
                    tone: "default",
                    label: t("entityUi.mcpViews.connecting"),
                    icon: <CircleNotchIcon className="animate-spin" />,
                },
            }
        if (endpoints.isPending) return undefined
        // The person can hold no sign-in of their own, and the project's does not help here.
        if (server.needsOwnSignIn && endpoint)
            return {
                kind: "badge",
                badge: {
                    kind: "status",
                    tone: "warning",
                    label: t("entityUi.needsSetup.reasonSignInNeeded"),
                },
            }
        const status = endpoint && getMcpConnectionStatus(endpoint)
        const fix = !target
            ? MCP_STATUS_FIX.not_signed_in
            : server.needsAuthorization
              ? MCP_STATUS_FIX.login_expired
              : status && status !== "connected"
                ? MCP_STATUS_FIX[status]
                : null
        return {
            kind: "action",
            label: t(fix?.action ?? "common.retry"),
            onSelect: fix ? connect : () => void tryAgain(),
            badge: {
                kind: "status",
                tone: "warning",
                label: t(fix?.reason ?? "entityUi.mcpViews.fixDidNotConnect"),
            },
        }
    }
    return <ListRow mark={<McpServerMark />} title={name} end={end()} />
}

const McpFixViewBody = ({params, nav}: ViewProps<McpFixViewParams>) => {
    const t = useT(mcpViewsCatalog)
    const endpoints = useAtomValue(mcpEndpointsQueryAtom)
    const rows: McpServerToFix[] = []
    const own: {server: McpServerToFix; endpoint: MCPEndpoint}[] = []
    for (const server of params.servers) {
        const endpoint = findCustomMcpEndpoint(endpoints.data, server.slug ?? server.name)
        if (server.needsOwnSignIn && endpoint?.user_sign_in !== undefined)
            own.push({server, endpoint})
        else rows.push(server)
    }
    useViewTitle(t("entityUi.mcpViews.fixTitle"))
    return (
        <PaneBody>
            <p className="m-0 text-label text-muted-foreground">
                {t("entityUi.mcpViews.fixIntro")}
            </p>
            {rows.length ? (
                <ListGroup aria-label={t("entityUi.mcpViews.fixTitle")}>
                    {rows.map((server) => (
                        <ServerRow key={server.name} server={server} push={nav.push} />
                    ))}
                </ListGroup>
            ) : null}
            {/* The project's sign-in does not help these: each holds the viewer's own. */}
            {own.map(({server, endpoint}) => (
                <McpOwnSignIn
                    key={server.name}
                    endpoint={endpoint}
                    label={endpoint.name || server.name}
                />
            ))}
        </PaneBody>
    )
}

export default McpFixViewBody
