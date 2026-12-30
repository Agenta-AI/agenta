import {useCallback, useMemo, useRef} from "react"

import {USER_ACCOUNT_SOURCE} from "@agenta/entities/accountChoice"
import {
    findCustomMcpEndpoint,
    getMcpConnectionStatus,
    mcpEndpointsQueryAtom,
    readMcpConnectionSlug,
    readMcpPolicy,
    readMcpToolCount,
    type MCPEndpoint,
    type McpServerPolicy,
} from "@agenta/entities/mcpEndpoint"
import {agentRequirementsAtomFamily, requirementForItem} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import mcpViewsCatalog from "@agenta/i18n/catalogs/entityUi.mcpViews"
import needsSetupCatalog from "@agenta/i18n/catalogs/entityUi.needsSetup"
import {PaneBody} from "@agenta/ui/pane"
import {Field} from "@agenta/ui/ui"
import {
    useSetViewParams,
    useViewTitle,
    type ConfigItemRef,
    type ViewProps,
} from "@agenta/ui/view-stack"
import {HardDrivesIcon} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import {HiddenToolRules} from "../../../../mcpEndpoint/HiddenToolRules"
import {McpHero} from "../../../../mcpEndpoint/McpHero"
import {useMcpPermissionSource} from "../../../../mcpEndpoint/useMcpPermissionSource"
import {AccountSelect} from "../accounts/AccountSelect"
import {McpAccountBlock} from "../accounts/McpAccountBlock"
import {
    findMcpIndex,
    mcpItemRef,
    mcpReplacementOptions,
    mcpsOf,
    readMcpAccountSource,
    removeMcpByRef,
    updateMcpByRef,
    withMcpAccountSource,
    withMcpConnectionSlug,
} from "../mcpRail"
import {needsReplacement} from "../needsSetup"
import {needsSetupAskText, needsSetupLabel} from "../needsSetupText"
import {PermissionsLater, SetupNotice} from "../SetupNotice"
import {ToolPermissionBody} from "../ToolPermissionBody"
import {useAgentConfigWriter} from "../useAgentConfigWriter"

import {mcpConnectView} from "./mcpConnectView"
import type {McpServerViewParams} from "./mcpServerView"
import {ReadOnlyAgentBanner} from "./ReadOnlyAgentBanner"
import {RemovedItemState} from "./RemovedItemState"
import {useCustomEndpoints, useReconnect} from "./useMcpEndpoints"
import {useRemoveFromAgent} from "./useRemoveFromAgent"

const McpServerViewBody = (props: ViewProps<McpServerViewParams>) =>
    "item" in props.params ? (
        <AgentServer {...props} item={props.params.item} />
    ) : (
        <ProjectServer {...props} slug={props.params.connectionSlug} />
    )

/** The server in an agent: account, permissions and removal write the agent configuration. */
const AgentServer = ({
    target,
    nav,
    item,
}: ViewProps<McpServerViewParams> & {item: ConfigItemRef}) => {
    const t = useT(mcpViewsCatalog)
    const writer = useAgentConfigWriter(target.kind === "agent_draft" ? target.revisionId : "")
    const mcps = mcpsOf(writer.agent)
    // Found by key in the list as it is now: a builder save that changes the list under the open
    // view never puts another server here.
    const index = findMcpIndex(mcps, item)
    const entry = index < 0 ? null : (mcps[index] as Record<string, unknown>)
    const endpoints = useCustomEndpoints()
    const slug = entry ? (readMcpConnectionSlug(entry) ?? undefined) : undefined
    const endpoint = slug ? findCustomMcpEndpoint(endpoints, slug) : undefined
    const name = endpoint?.name || slug || item.key.replace(/^@slug:/, "")
    useViewTitle(name)

    const update = useCallback(
        (next: (entry: Record<string, unknown>) => Record<string, unknown>) =>
            writer.update((agent) => ({...agent, mcps: updateMcpByRef(mcpsOf(agent), item, next)})),
        [writer, item],
    )
    const onReconnect = useReconnect(endpoint, nav)
    // The server's needs-setup check, read as the section row reads it.
    const requirements = useAtomValue(agentRequirementsAtomFamily(writer.revisionId))
    const requirement = requirementForItem(requirements ?? [], {kinds: ["mcp_server"], slug})
    const {isSuccess, isFetching} = useAtomValue(mcpEndpointsQueryAtom)
    const setup = needsReplacement(requirement) ? requirement : undefined
    // Without an answer from the check, the project's own list says that the server is gone.
    const needsSetup =
        Boolean(setup) || (!requirements && isSuccess && !isFetching && Boolean(slug) && !endpoint)
    const setParams = useSetViewParams<McpServerViewParams>()
    // The connect view can return after auto-save replaced the revision: write through the latest.
    const writerRef = useRef(writer)
    writerRef.current = writer
    const pointAt = useCallback(
        (nextSlug: string) => {
            const latest = writerRef.current
            if (latest.readOnly) return
            const list = mcpsOf(latest.agent)
            const at = findMcpIndex(list, item)
            if (at < 0) return
            const next = updateMcpByRef(list, item, (current) =>
                withMcpConnectionSlug(current, nextSlug),
            )
            latest.update((agent) => ({...agent, mcps: next}))
            // Two entries with one name are addressed by slug, so the address moves with it.
            const ref = mcpItemRef(next[at], next)
            if (ref) setParams({item: ref})
        },
        [item, setParams],
    )
    const projectStatus = endpoint ? getMcpConnectionStatus(endpoint) : undefined
    // The list reads with the project's sign-in while there is one, else with the viewer's own.
    const personal = readMcpAccountSource(entry) === USER_ACCOUNT_SOURCE
    const projectSignedIn = projectStatus === "connected"
    const ownSignIn = endpoint?.user_sign_in?.is_ready === true
    const accountContext = useMemo(
        () => ({revisionId: writer.revisionId, agent: writer.agent}),
        [writer.revisionId, writer.agent],
    )
    const onPolicy = useCallback(
        (policy: McpServerPolicy) => update((current) => ({...current, policy})),
        [update],
    )
    const {hiddenRules, needsSignIn, reload, ...permissions} = useMcpPermissionSource({
        slug,
        cachedToolCount: endpoint ? readMcpToolCount(endpoint) : null,
        policy: readMcpPolicy(entry),
        onChange: onPolicy,
        listTools: projectSignedIn || (personal && ownSignIn),
        accountSource: personal && !projectSignedIn ? USER_ACCOUNT_SOURCE : "agent",
    })
    const removeDialog = useRemoveFromAgent({
        enabled: Boolean(entry) && !writer.readOnly,
        name,
        onRemove: () => {
            writer.update((agent) => ({...agent, mcps: removeMcpByRef(mcpsOf(agent), item)}))
            void nav.back()
        },
    })

    if (!entry) {
        return (
            <RemovedItemState
                icon={<HardDrivesIcon />}
                message={t("entityUi.mcpViews.removedState")}
                onBack={() => void nav.back()}
            />
        )
    }

    // A refused personal sign-in is repaired in "Your sign-in", never by the project's consent.
    const status = personal ? undefined : needsSignIn ? "login_expired" : projectStatus
    const blocked = status === "login_expired"

    if (needsSetup)
        return (
            <PaneBody>
                <McpHero
                    name={name}
                    endpoint={endpoint}
                    toolPrefix={typeof entry.name === "string" ? entry.name : undefined}
                    status={undefined}
                    needsSetup={needsSetupLabel()}
                />
                {writer.readOnly ? <ReadOnlyAgentBanner /> : null}
                <ServerSetup
                    name={name}
                    turnedOff={setup?.reason === "turned_off"}
                    ask={setup ? needsSetupAskText(setup) : null}
                    options={mcpReplacementOptions(endpoints, mcps, entry)}
                    onPick={pointAt}
                    onConnect={() =>
                        void nav.push?.(
                            mcpConnectView,
                            {
                                // The sign-in goes to whoever the agent already uses.
                                owners: [personal ? "user" : "project"],
                                onConnected: (created) => pointAt(created.slug),
                            },
                            {kind: "project"},
                        )
                    }
                    disabled={writer.readOnly}
                />
                {removeDialog}
            </PaneBody>
        )

    return (
        <PaneBody>
            <McpHero
                name={name}
                endpoint={endpoint}
                toolPrefix={typeof entry.name === "string" ? entry.name : undefined}
                status={status}
                onReconnect={writer.readOnly ? undefined : onReconnect}
            />
            {writer.readOnly ? <ReadOnlyAgentBanner /> : null}
            <McpAccountBlock
                endpoint={endpoint}
                source={personal ? USER_ACCOUNT_SOURCE : "agent"}
                onChange={(source) => update((current) => withMcpAccountSource(current, source))}
                context={accountContext}
                disabled={writer.readOnly || blocked}
                // The project's sign-in reads the list while there is one.
                signInRefused={needsSignIn && !projectSignedIn}
                onSignedIn={reload}
            />
            <ToolPermissionBody {...permissions} disabled={writer.readOnly} blocked={blocked}>
                <HiddenToolRules rules={hiddenRules} disabled={writer.readOnly} />
            </ToolPermissionBody>
            {removeDialog}
        </PaneBody>
    )
}

/** A missing or turned-off server: pick another of the project's, or connect one. */
const ServerSetup = ({
    name,
    turnedOff,
    ask,
    options,
    onPick,
    onConnect,
    disabled,
}: {
    name: string
    turnedOff: boolean
    ask: string | null
    options: MCPEndpoint[]
    onPick: (slug: string) => void
    onConnect: () => void
    disabled: boolean
}) => {
    const t = useT(needsSetupCatalog)
    return (
        <>
            <SetupNotice
                title={t(
                    turnedOff
                        ? "entityUi.needsSetup.serverOffTitle"
                        : "entityUi.needsSetup.serverMissingTitle",
                )}
                body={t(
                    turnedOff
                        ? "entityUi.needsSetup.serverOffBody"
                        : "entityUi.needsSetup.serverMissingBody",
                    {name},
                )}
                ask={ask}
            />
            <Field
                label={t("entityUi.needsSetup.server")}
                tooltip={t("entityUi.needsSetup.serverNote")}
            >
                <AccountSelect
                    icon={<HardDrivesIcon />}
                    placeholder={t(
                        options.length > 0
                            ? "entityUi.needsSetup.chooseServer"
                            : "entityUi.needsSetup.noServerYet",
                    )}
                    value=""
                    options={options.flatMap(({slug, name}) =>
                        slug ? [{value: slug, label: name || slug}] : [],
                    )}
                    onChange={onPick}
                    onConnect={onConnect}
                    connectLabel={t(
                        options.length > 0
                            ? "entityUi.needsSetup.connectAnotherServer"
                            : "entityUi.needsSetup.connectServer",
                    )}
                    disabled={disabled}
                />
            </Field>
            <PermissionsLater name={name} />
        </>
    )
}

const NO_POLICY: McpServerPolicy = {}
const ignore = () => undefined

/** The project's connection: the same body, off. A permission belongs to an agent. */
const ProjectServer = ({nav, slug}: ViewProps<McpServerViewParams> & {slug: string}) => {
    const endpoint = findCustomMcpEndpoint(useCustomEndpoints(), slug)
    const name = endpoint?.name || slug
    useViewTitle(name)
    const onReconnect = useReconnect(endpoint, nav)
    const status = endpoint ? getMcpConnectionStatus(endpoint) : undefined
    const {
        hiddenRules: _,
        reload: _reload,
        needsSignIn,
        ...permissions
    } = useMcpPermissionSource({
        slug,
        cachedToolCount: endpoint ? readMcpToolCount(endpoint) : null,
        policy: NO_POLICY,
        onChange: ignore,
        listTools: status === "connected",
    })
    return (
        <PaneBody>
            <McpHero
                name={name}
                endpoint={endpoint}
                status={needsSignIn ? "login_expired" : status}
                onReconnect={onReconnect}
            />
            <ToolPermissionBody {...permissions} disabled />
        </PaneBody>
    )
}

export default McpServerViewBody
