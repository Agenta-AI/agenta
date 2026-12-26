import {useCallback} from "react"

import {
    findCustomMcpEndpoint,
    getMcpConnectionStatus,
    readMcpConnectionSlug,
    readMcpPolicy,
    readMcpToolCount,
    type McpServerPolicy,
} from "@agenta/entities/mcpEndpoint"
import {useT} from "@agenta/i18n"
import mcpViewsCatalog from "@agenta/i18n/catalogs/entityUi.mcpViews"
import {PaneBody} from "@agenta/ui/pane"
import {useViewTitle, type ViewProps} from "@agenta/ui/view-stack"
import {HardDrivesIcon} from "@phosphor-icons/react"

import {HiddenToolRules} from "../../../../mcpEndpoint/HiddenToolRules"
import {McpHero} from "../../../../mcpEndpoint/McpHero"
import {useMcpPermissionSource} from "../../../../mcpEndpoint/useMcpPermissionSource"
import {mcpEntryIndex, mcpsOf, updateMcpAt} from "../mcpRail"
import {ToolPermissionBody} from "../ToolPermissionBody"
import {useAgentConfigWriter} from "../useAgentConfigWriter"

import type {McpPermissionsViewParams} from "./mcpPermissionsView"
import {RemovedItemState} from "./RemovedItemState"
import {useCustomEndpoints, useReconnect} from "./useMcpEndpoints"

const McpPermissionsViewBody = ({params, target, nav}: ViewProps<McpPermissionsViewParams>) => {
    const t = useT(mcpViewsCatalog)
    const {entry: address, picked} = params
    const writer = useAgentConfigWriter(target.kind === "agent_draft" ? target.revisionId : "")
    const mcps = mcpsOf(writer.agent)
    const found = mcps[mcpEntryIndex(mcps, address)]
    const entry: Record<string, unknown> | null =
        found && typeof found === "object" ? {...found} : null
    const slug = picked?.slug ?? (entry ? readMcpConnectionSlug(entry) : undefined) ?? undefined
    const endpoints = useCustomEndpoints()
    const endpoint = slug ? findCustomMcpEndpoint(endpoints, slug) : undefined
    const reconnect = useReconnect(endpoint, nav)
    useViewTitle(t("entityUi.mcpViews.permissions"))

    const status = endpoint ? getMcpConnectionStatus(endpoint) : undefined
    const onChange = useCallback(
        (policy: McpServerPolicy) =>
            writer.update((agent) => {
                const list = mcpsOf(agent)
                return {
                    ...agent,
                    mcps: updateMcpAt(list, mcpEntryIndex(list, address), (current) => ({
                        ...current,
                        policy,
                    })),
                }
            }),
        [writer, address],
    )
    const {
        hiddenRules,
        needsSignIn,
        reload: _,
        ...permissions
    } = useMcpPermissionSource({
        slug,
        cachedToolCount: endpoint ? readMcpToolCount(endpoint) : null,
        policy: readMcpPolicy(entry),
        onChange,
        listTools: status === "connected",
    })
    if (!entry)
        return (
            <RemovedItemState
                icon={<HardDrivesIcon />}
                message={t("entityUi.mcpViews.removedState")}
                onBack={() => void nav.back()}
            />
        )
    const shownStatus = needsSignIn ? "login_expired" : status
    return (
        <PaneBody>
            <McpHero
                name={endpoint?.name || slug || ""}
                endpoint={endpoint}
                toolPrefix={
                    picked?.prefix ?? (typeof entry.name === "string" ? entry.name : undefined)
                }
                status={shownStatus}
                onReconnect={writer.readOnly ? undefined : reconnect}
            />
            <ToolPermissionBody
                {...permissions}
                disabled={writer.readOnly}
                blocked={shownStatus === "login_expired"}
            >
                <HiddenToolRules rules={hiddenRules} disabled={writer.readOnly} />
            </ToolPermissionBody>
        </PaneBody>
    )
}

export default McpPermissionsViewBody
