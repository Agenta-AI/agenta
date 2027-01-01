import {useState} from "react"

import {
    buildMcpConnectionRef,
    isLegacyMcpItem,
    mcpEndpointsQueryAtom,
    readMcpConnectionSlug,
    RESERVED_TOOL_PREFIX,
    toolPrefixFromName,
} from "@agenta/entities/mcpEndpoint"
import {agentRequirementsAtomFamily, requirementForItem} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import mcpViewsCatalog from "@agenta/i18n/catalogs/entityUi.mcpViews"
import {McpServerMark} from "@agenta/ui/agent-icon"
import {Banner, ListGroup, ListGroupSkeleton, ListRow, SimpleTooltip} from "@agenta/ui/composed"
import {PaneBody, useIsPanePhone} from "@agenta/ui/pane"
import {
    Button,
    Field,
    Input,
    Select,
    SelectContent,
    SelectItem,
    SelectSeparator,
    SelectTrigger,
    SelectValue,
    SkeletonBlock,
} from "@agenta/ui/ui"
import {useViewForm, useViewTitle, type ViewProps} from "@agenta/ui/view-stack"
import {HardDrivesIcon, PlusIcon, ShieldCheckIcon} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import {mcpEntryIndex, mcpsOf, updateMcpAt} from "../mcpRail"
import {needsSetupLabel, needsSetupReasonText} from "../needsSetupText"
import {useAgentConfigWriter} from "../useAgentConfigWriter"

import {mcpConnectView} from "./mcpConnectView"
import {mcpPermissionsView} from "./mcpPermissionsView"
import type {McpRepairViewParams} from "./mcpRepairView"
import {RemovedItemState} from "./RemovedItemState"
import {useCustomEndpoints} from "./useMcpEndpoints"
import {useRemoveFromAgent} from "./useRemoveFromAgent"

/** The value of the select's last row, which connects a server and picks nothing. */
const CONNECT = "__connect__"

const McpRepairViewBody = ({params, target, nav}: ViewProps<McpRepairViewParams>) => {
    const t = useT(mcpViewsCatalog, commonCatalog)
    const writer = useAgentConfigWriter(target.kind === "agent_draft" ? target.revisionId : "")
    const mcps = mcpsOf(writer.agent)
    const index = mcpEntryIndex(mcps, params)
    const found = mcps[index]
    const entry: Record<string, unknown> | null =
        found && typeof found === "object" ? {...found} : null
    const endpoints = useCustomEndpoints()
    // The list loads, or did not load: nothing says yet that a connection is gone.
    const unread = useAtomValue(mcpEndpointsQueryAtom).data === undefined
    // The prefix is frozen when a connection is picked: a later rename must not rename its tools.
    const [picked, setPicked] = useState<{slug: string; prefix: string} | null>(null)
    const savedSlug = entry ? readMcpConnectionSlug(entry) : undefined
    const savedPrefix = typeof entry?.name === "string" ? entry.name : ""
    const slug = picked?.slug ?? savedSlug
    const selected = endpoints.find((endpoint) => endpoint.slug === slug)
    const prefix = picked?.prefix ?? savedPrefix
    const reserved = prefix === RESERVED_TOOL_PREFIX
    const savedLegacy = entry !== null && isLegacyMcpItem(entry)
    const legacy = savedLegacy && !picked
    const unsaved =
        picked !== null &&
        (savedLegacy || picked.slug !== savedSlug || picked.prefix !== savedPrefix)

    // A legacy entry shows the connection of its own name, which a select cannot pick: Save moves it.
    const next =
        picked ??
        (savedLegacy && selected?.slug ? {slug: selected.slug, prefix: savedPrefix} : null)

    const requirements = useAtomValue(agentRequirementsAtomFamily(writer.revisionId))
    const requirement =
        requirements && !picked
            ? requirementForItem(requirements, {
                  kinds: ["mcp_server", "mcp_sign_in"],
                  slug: savedSlug,
              })
            : undefined

    const name = selected?.name || savedPrefix || slug || t("entityUi.mcpViews.server")
    useViewTitle(name)
    // On the desktop the server's row has the bin.
    const phone = useIsPanePhone()
    const removeDialog = useRemoveFromAgent({
        enabled: phone && Boolean(entry) && !writer.readOnly,
        name,
        onRemove: () => {
            writer.update((agent) => {
                const list = mcpsOf(agent)
                const at = mcpEntryIndex(list, params)
                return {...agent, mcps: list.filter((_, i) => i !== at)}
            })
            // The entry is gone, so its unsaved pick has nothing to ask about.
            nav.cancel()
        },
    })
    useViewForm({
        dirty: unsaved,
        saveWhenClean: (legacy && !unread && !writer.readOnly) || undefined,
        blocked: unread
            ? null
            : !selected
              ? t("entityUi.mcpViews.selectConnectionFirst")
              : reserved
                ? t("entityUi.mcpViews.prefixReserved")
                : null,
        ...(entry ? {} : {actionRow: false as const}),
        // Only these two fields: the permissions view can write the policy while this form is open.
        save: async () => {
            if (!next) return true
            return writer.save((agent) => {
                const list = mcpsOf(agent)
                return {
                    ...agent,
                    mcps: updateMcpAt(list, mcpEntryIndex(list, params), (current) => ({
                        ...current,
                        name: next.prefix,
                        connection: buildMcpConnectionRef(next.slug),
                    })),
                }
            })
        },
    })

    if (!entry)
        return (
            <RemovedItemState
                icon={<HardDrivesIcon />}
                message={t("entityUi.mcpViews.removedState")}
                onBack={() => void nav.back()}
            />
        )

    const pick = (server: {slug: string; name: string}) =>
        setPicked({slug: server.slug, prefix: toolPrefixFromName(server.name) ?? server.slug})
    const connect = () =>
        void nav.push?.(mcpConnectView, {owners: ["project"], onConnected: pick}, {kind: "project"})
    const problem =
        requirement?.reason === "needs_sign_in"
            ? t("entityUi.mcpViews.signInExpired")
            : (needsSetupReasonText(requirement?.reason) ?? undefined)
    const gone = Boolean(slug) && !selected && !unread
    const permissionsOff =
        !selected && !unread
            ? t("entityUi.mcpViews.selectConnectionFirst")
            : reserved
              ? t("entityUi.mcpViews.prefixReserved")
              : // Any other problem shows in the permissions view, as a badge.
                requirement?.reason === "needs_sign_in"
                ? problem
                : undefined

    return (
        <PaneBody>
            {legacy ? <Banner tone="info">{t("entityUi.mcpViews.legacyServer")}</Banner> : null}
            <Field
                label={t("entityUi.mcpViews.connection")}
                error={gone && !legacy ? t("entityUi.mcpViews.connectionGoneFix") : null}
            >
                {unread ? (
                    <SkeletonBlock
                        shape="soft"
                        className="h-control in-data-[part-size=phone]:h-[var(--phone-field)]"
                    />
                ) : (
                    <Select
                        value={selected?.slug ?? ""}
                        onValueChange={(next) => {
                            if (next === CONNECT) return connect()
                            const endpoint = endpoints.find((row) => row.slug === next)
                            if (endpoint?.slug)
                                pick({slug: endpoint.slug, name: endpoint.name || endpoint.slug})
                        }}
                        disabled={writer.readOnly}
                    >
                        <SelectTrigger aria-invalid={(gone && !legacy) || undefined}>
                            <SelectValue
                                placeholder={
                                    gone && !legacy
                                        ? t("entityUi.mcpViews.connectionGone")
                                        : t("entityUi.mcpViews.selectConnection")
                                }
                            />
                        </SelectTrigger>
                        <SelectContent>
                            {endpoints.length === 0 ? (
                                <div className="flex flex-col items-center gap-0.5 px-2 py-4 text-center">
                                    <span className="text-label font-medium">
                                        {t("entityUi.mcpViews.noConnections")}
                                    </span>
                                    <span className="text-meta text-muted-foreground">
                                        {t("entityUi.mcpViews.noConnectionsHint")}
                                    </span>
                                </div>
                            ) : (
                                endpoints.flatMap((endpoint) =>
                                    endpoint.slug
                                        ? [
                                              <SelectItem key={endpoint.slug} value={endpoint.slug}>
                                                  {endpoint.name || endpoint.slug}
                                              </SelectItem>,
                                          ]
                                        : [],
                                )
                            )}
                            <SelectSeparator />
                            <SelectItem value={CONNECT}>
                                <span className="flex items-center gap-2">
                                    <PlusIcon aria-hidden />
                                    {t("common.connect")}
                                </span>
                            </SelectItem>
                        </SelectContent>
                    </Select>
                )}
            </Field>
            {unread ? (
                <ListGroupSkeleton rows={1} lines={2} />
            ) : (
                <ListGroup aria-label={t("entityUi.mcpViews.server")} lines={2}>
                    <ListRow
                        mark={<McpServerMark />}
                        title={t("entityUi.mcpViews.server")}
                        meta={
                            problem ||
                            selected?.data.route.base_url ||
                            (gone && !legacy
                                ? t("entityUi.mcpViews.noConnection")
                                : t("entityUi.mcpViews.noConnectionSelected"))
                        }
                        end={
                            requirement && {
                                kind: "badge",
                                badge: {kind: "status", tone: "warning", label: needsSetupLabel()},
                            }
                        }
                    />
                </ListGroup>
            )}
            <Field
                label={t("entityUi.mcpViews.toolPrefix")}
                tooltip={t("entityUi.mcpViews.toolPrefixHint")}
                error={reserved ? t("entityUi.mcpViews.prefixReserved") : null}
                reserveError
            >
                <Input
                    className="font-mono"
                    value={(selected || unread) && prefix ? `${prefix}_` : ""}
                    readOnly
                    disabled
                />
            </Field>
            <SimpleTooltip title={permissionsOff}>
                <span className="inline-flex self-start">
                    <Button
                        variant="outline"
                        size="sm"
                        disabled={writer.readOnly || unread || Boolean(permissionsOff)}
                        onClick={() =>
                            void nav.push?.(
                                mcpPermissionsView,
                                {entry: params, picked: next ?? undefined},
                                target,
                            )
                        }
                    >
                        <ShieldCheckIcon data-icon="inline-start" />
                        {t("entityUi.mcpViews.setPermissions")}
                    </Button>
                </span>
            </SimpleTooltip>
            {removeDialog}
        </PaneBody>
    )
}

export default McpRepairViewBody
