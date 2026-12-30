import {useCallback, useMemo, useRef, useState} from "react"

import {USER_ACCOUNT_SOURCE} from "@agenta/entities/accountChoice"
import {
    deleteMcpEndpointAtom,
    findCustomMcpEndpoint,
    getMcpConnectionStatus,
    hostnameLabel,
    mcpEndpointsQueryAtom,
    mcpReconnectTarget,
    readMcpConnectionSlug,
    type McpSignInOwner,
} from "@agenta/entities/mcpEndpoint"
import {personalAccountsAccessAtom} from "@agenta/entities/secret"
import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import addSubagentCatalog from "@agenta/i18n/catalogs/entityUi.addSubagent"
import integrationViewsCatalog from "@agenta/i18n/catalogs/entityUi.integrationViews"
import mcpConnectCatalog from "@agenta/i18n/catalogs/entityUi.mcpConnect"
import {firstReadFailed} from "@agenta/shared/utils"
import {PaneBody, usePaneToast} from "@agenta/ui/pane"
import {useViewHeader, useViewTitle, type ViewProps} from "@agenta/ui/view-stack"
import {useAtomValue, useSetAtom} from "jotai"

import {ConnectionActionDialog} from "../../../../gatewayTool/components/ConnectionActionDialog"
import {McpAddServerList, type McpConnectionOption} from "../../../../mcpEndpoint/McpAddServerList"
import {buildMcpAgentItem, mcpItemRef, mcpsOf, withMcpAccountSource} from "../mcpRail"
import {useAgentConfigWriter} from "../useAgentConfigWriter"

import type {McpAddViewParams} from "./mcpAddView"
import {mcpConnectView} from "./mcpConnectView"
import {mcpServerView} from "./mcpServerView"
import {RemoveFromAgentDialog} from "./RemoveFromAgentDialog"
import {useCustomEndpoints} from "./useMcpEndpoints"

const ADD_FAILED = "mcp-add"

const slugOf = (item: unknown): string | null =>
    item && typeof item === "object" ? (readMcpConnectionSlug({...item}) ?? null) : null

const McpAddViewBody = ({target, nav}: ViewProps<McpAddViewParams>) => {
    const t = useT(mcpConnectCatalog, integrationViewsCatalog, addSubagentCatalog, commonCatalog)
    useViewTitle(t("entityUi.mcpConnect.addMcpServer"))
    const writer = useAgentConfigWriter(target.kind === "agent_draft" ? target.revisionId : "")
    const query = useAtomValue(mcpEndpointsQueryAtom)
    const endpoints = useCustomEndpoints()
    const mcps = mcpsOf(writer.agent)
    const failed = firstReadFailed(query)

    const options = useMemo<McpConnectionOption[]>(() => {
        const onAgent = new Set(mcps.flatMap((item) => slugOf(item) ?? []))
        // The agent's own servers still show when the project's list did not load.
        const all: McpConnectionOption[] = failed
            ? [...onAgent].map((slug) => ({
                  slug,
                  name: slug,
                  host: "",
                  status: "connected",
                  added: true,
              }))
            : endpoints.flatMap((endpoint) =>
                  endpoint.slug
                      ? [
                            {
                                slug: endpoint.slug,
                                name: endpoint.name || endpoint.slug,
                                host: hostnameLabel(endpoint.data.route.base_url ?? ""),
                                status: getMcpConnectionStatus(endpoint),
                                added: onAgent.has(endpoint.slug),
                            },
                        ]
                      : [],
              )
        return all.sort((a, b) => a.name.localeCompare(b.name))
    }, [endpoints, mcps, failed])

    const {push, replace} = nav
    const toast = usePaneToast()
    const [adding, setAdding] = useState<{slug: string; name: string} | null>(null)
    /**
     * Adds the server to the agent, then opens its view in place of this one. A server signed in
     * with "Only me" starts on each person's own sign-in, the one it has.
     */
    const add = useCallback(
        async (option: {slug: string; name: string; owner?: McpSignInOwner}) => {
            const built = buildMcpAgentItem(option)
            const item =
                option.owner === "user" ? withMcpAccountSource(built, USER_ACCOUNT_SOURCE) : built
            // The writer skips a write while the configuration loads, or without the edit right.
            const written: {mcps: unknown[] | null} = {mcps: null}
            toast.dismiss(ADD_FAILED)
            setAdding(option)
            const saved = await writer.save((agent) => {
                written.mcps = [...mcpsOf(agent), item]
                return {...agent, mcps: written.mcps}
            })
            setAdding(null)
            if (!saved) {
                toast.show({
                    id: ADD_FAILED,
                    kind: "error",
                    text: t("entityUi.addSubagent.addFailed", {name: option.name}),
                    action: {
                        label: t("common.retry"),
                        onSelect: () => void addRef.current(option),
                    },
                })
                return
            }
            const ref = written.mcps ? mcpItemRef(item, written.mcps) : null
            if (ref) void replace(mcpServerView, {item: ref}, target)
        },
        [writer, replace, target, toast, t],
    )
    // Auto-save may have moved the revision during the sign-in: call this view's add as it is then.
    const addRef = useRef(add)
    addRef.current = add

    // With no agent the sign-in is the project's.
    const access = useAtomValue(personalAccountsAccessAtom)
    const askOwner = target.kind === "agent_draft" && access === "on"
    const connect = () =>
        void push?.(
            mcpConnectView,
            {
                owners: askOwner ? ["user", "project"] : undefined,
                onConnected: (endpoint) => void addRef.current(endpoint),
            },
            {kind: "project"},
        )
    const load = failed ? "failed" : query.isPending ? "loading" : "ready"
    // An empty project has the button in its own block.
    const empty = load === "ready" && options.length === 0
    useViewHeader({
        actions: empty
            ? []
            : [
                  {
                      key: "connect",
                      label: t("entityUi.mcpConnect.connect"),
                      icon: null,
                      display: "button",
                      onSelect: connect,
                      disabledReason: adding
                          ? t("entityUi.addSubagent.addingName", {name: adding.name})
                          : undefined,
                  },
              ],
    })
    const reconnect = (option: McpConnectionOption) => {
        const reconnectTarget = mcpReconnectTarget(findCustomMcpEndpoint(endpoints, option.slug))
        if (!reconnectTarget) return
        // A server that is not on the agent yet joins it once it is signed in again.
        void push?.(
            mcpConnectView,
            {
                reconnect: reconnectTarget,
                onConnected: option.added ? undefined : (endpoint) => void addRef.current(endpoint),
            },
            {kind: "project"},
        )
    }

    const deleteEndpoint = useSetAtom(deleteMcpEndpointAtom)
    const [question, setQuestion] = useState<{
        kind: "remove" | "delete"
        option: McpConnectionOption
    } | null>(null)
    const close = () => setQuestion(null)
    /** Every item of that server leaves the agent. */
    const takeOffAgent = (slug: string) =>
        writer.update((agent) => ({
            ...agent,
            mcps: mcpsOf(agent).filter((item) => slugOf(item) !== slug),
        }))

    return (
        <PaneBody>
            <McpAddServerList
                options={options}
                load={load}
                adding={adding}
                retrying={query.isFetching}
                onRefresh={() => void query.refetch()}
                onConnectServer={connect}
                onAdd={(option) => void add(option)}
                onReconnect={reconnect}
                onDelete={(option) => setQuestion({kind: "delete", option})}
                onRemoveFromAgent={
                    writer.readOnly ? undefined : (option) => setQuestion({kind: "remove", option})
                }
            />
            <RemoveFromAgentDialog
                open={question?.kind === "remove"}
                name={question?.option.name ?? ""}
                body={t("entityUi.integrationViews.connectionStays")}
                onConfirm={() => {
                    if (question) takeOffAgent(question.option.slug)
                }}
                onCancel={close}
            />
            {question?.kind === "delete" ? (
                <ConnectionActionDialog
                    action="delete"
                    name={question.option.name}
                    onConfirm={async () => {
                        const {slug, added} = question.option
                        const id = findCustomMcpEndpoint(endpoints, slug)?.id
                        // With no message the dialog stays open and shows its own line.
                        if (!id) throw new Error()
                        await deleteEndpoint(id)
                        // The agent keeps no reference to a server that is gone.
                        if (added) takeOffAgent(slug)
                    }}
                    onClose={close}
                />
            ) : null}
        </PaneBody>
    )
}

export default McpAddViewBody
