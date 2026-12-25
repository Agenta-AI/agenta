import {useCallback, useMemo, useState} from "react"

import {USER_ACCOUNT_SOURCE} from "@agenta/entities/accountChoice"
import {
    findCustomMcpEndpoint,
    getMcpConnectionStatus,
    readMcpConnectionSlug,
    readMcpPolicy,
    readMcpToolCount,
    type McpServerPolicy,
} from "@agenta/entities/mcpEndpoint"
import {useT} from "@agenta/i18n"
import integrationViewsCatalog from "@agenta/i18n/catalogs/entityUi.integrationViews"
import mcpViewsCatalog from "@agenta/i18n/catalogs/entityUi.mcpViews"
import {PaneBody} from "@agenta/ui/pane"
import {
    useViewHeader,
    useViewTitle,
    type ConfigItemRef,
    type ViewProps,
} from "@agenta/ui/view-stack"
import {HardDrivesIcon, TrashIcon} from "@phosphor-icons/react"

import {HiddenToolRules} from "../../../../mcpEndpoint/HiddenToolRules"
import {McpHero} from "../../../../mcpEndpoint/McpHero"
import {useMcpPermissionSource} from "../../../../mcpEndpoint/useMcpPermissionSource"
import {McpAccountBlock} from "../accounts/McpAccountBlock"
import {
    findMcpIndex,
    readMcpAccountSource,
    mcpsOf,
    removeMcpByRef,
    updateMcpByRef,
    withMcpAccountSource,
} from "../mcpRail"
import {ToolPermissionBody} from "../ToolPermissionBody"
import {useAgentConfigWriter} from "../useAgentConfigWriter"

import type {McpServerViewParams} from "./mcpServerView"
import {ReadOnlyAgentBanner} from "./ReadOnlyAgentBanner"
import {RemovedItemState} from "./RemovedItemState"
import {RemoveFromAgentDialog} from "./RemoveFromAgentDialog"
import {useCustomEndpoints, useReconnect} from "./useMcpEndpoints"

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
    const t = useT(mcpViewsCatalog, integrationViewsCatalog)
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
    const [confirming, setConfirming] = useState(false)

    const update = useCallback(
        (next: (entry: Record<string, unknown>) => Record<string, unknown>) =>
            writer.update((agent) => ({...agent, mcps: updateMcpByRef(mcpsOf(agent), item, next)})),
        [writer, item],
    )
    const onReconnect = useReconnect(endpoint, nav)
    const projectStatus = endpoint ? getMcpConnectionStatus(endpoint) : undefined
    // Each person's own sign-in: the project's state is not whose account runs. The tool list reads
    // with the project's sign-in while there is one, else with the viewer's own.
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
    const {hiddenRules, needsSignIn, ...permissions} = useMcpPermissionSource({
        slug,
        cachedToolCount: endpoint ? readMcpToolCount(endpoint) : null,
        policy: readMcpPolicy(entry),
        onChange: onPolicy,
        listTools: projectSignedIn || (personal && ownSignIn),
        accountSource: personal && !projectSignedIn ? USER_ACCOUNT_SOURCE : "agent",
    })
    useViewHeader({
        menu:
            entry && !writer.readOnly
                ? [
                      {
                          key: "remove",
                          label: t("entityUi.integrationViews.removeFromAgent"),
                          icon: <TrashIcon />,
                          tone: "destructive",
                          onSelect: () => setConfirming(true),
                      },
                  ]
                : undefined,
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
    const remove = () => {
        writer.update((agent) => ({...agent, mcps: removeMcpByRef(mcpsOf(agent), item)}))
        void nav.back()
    }

    return (
        <PaneBody>
            {writer.readOnly ? <ReadOnlyAgentBanner /> : null}
            <McpHero
                name={name}
                endpoint={endpoint}
                toolPrefix={typeof entry.name === "string" ? entry.name : undefined}
                status={status}
                onReconnect={writer.readOnly ? undefined : onReconnect}
            />
            <McpAccountBlock
                endpoint={endpoint}
                source={personal ? USER_ACCOUNT_SOURCE : "agent"}
                onChange={(source) => update((current) => withMcpAccountSource(current, source))}
                context={accountContext}
                disabled={writer.readOnly || blocked}
                // The project's sign-in reads the list while there is one.
                signInRefused={needsSignIn && !projectSignedIn}
            />
            <ToolPermissionBody {...permissions} disabled={writer.readOnly} blocked={blocked}>
                <HiddenToolRules rules={hiddenRules} disabled={writer.readOnly} />
            </ToolPermissionBody>
            <RemoveFromAgentDialog
                open={confirming}
                name={name}
                body={t("entityUi.integrationViews.connectionStays")}
                onConfirm={remove}
                onCancel={() => setConfirming(false)}
            />
        </PaneBody>
    )
}

const NO_POLICY: McpServerPolicy = {}
const ignore = () => undefined

/** The project's connection: the same body, off. A permission belongs to an agent. */
const ProjectServer = ({slug}: ViewProps<McpServerViewParams> & {slug: string}) => {
    const endpoint = findCustomMcpEndpoint(useCustomEndpoints(), slug)
    const name = endpoint?.name || slug
    useViewTitle(name)
    const status = endpoint ? getMcpConnectionStatus(endpoint) : undefined
    const {
        hiddenRules: _,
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
            />
            <ToolPermissionBody {...permissions} disabled />
        </PaneBody>
    )
}

export default McpServerViewBody
