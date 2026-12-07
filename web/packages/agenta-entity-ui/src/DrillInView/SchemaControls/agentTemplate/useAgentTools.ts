/**
 * Tool-list management for the Integrations section. The `tools` array mixes inline function,
 * builtin, gateway, and `type:"reference"` workflow tools (#4860). This hook owns the integration
 * writes plus the derived sets the section needs; subagents are written by their own views
 * (`subagentReference.ts`).
 */
import {useCallback, useMemo} from "react"

import {migrateIntegration} from "../gatewayMigration"
import {defaultIntegrationPermissions, mergeToolPermission} from "../integrationPolicy"
import {
    addGatewayConnectionAccount,
    buildIntegrationRows,
    clampGatewayPermissions,
    findGatewayConnectionIndex,
    integrationRowsOf,
    parseGatewayConnection,
    setGatewayConnectionAccountName,
    setGatewayConnectionPermissions,
    setGatewayConnectionSource,
    upsertGatewayConnection,
    type GatewayConnectionPermissions,
    type GatewayConnectionSource,
    type GatewayConnectionTarget,
    type GatewayPermission,
} from "../toolUtils"

import {useAgentConfigScope} from "./agentConfigScope"
import type {ItemKind} from "./itemKinds"

export function useAgentTools({
    config,
    onChange,
    openCreate,
}: {
    config: Record<string, unknown>
    onChange: (next: Record<string, unknown>) => void
    /** Opens the shared item-config drawer in "create" mode (for inline function tools). */
    openCreate: (kind: ItemKind, seed: Record<string, unknown>, view: "form" | "json") => void
}) {
    // Tools live as a flat array on the agent definition (the same tool-object shape the
    // prompt control uses, so the backend resolver parses them identically).
    const allowedPermissions = useAgentConfigScope()?.allowedPermissions
    const tools = useMemo(
        () => (Array.isArray(config.tools) ? (config.tools as unknown[]) : []),
        [config.tools],
    )
    const setTools = useCallback(
        (next: unknown[]) => onChange({...config, tools: next}),
        [config, onChange],
    )

    // ── Integrations: one `gateway_connection` entry per provider, integration and account ───
    const integrationRows = useMemo(() => buildIntegrationRows(tools), [tools])

    /**
     * Add an integration, or point the entry `target` names at another connection. Either way it
     * is ONE write to ONE entry. A swap keeps the policy the author already set and changes the
     * connection slug, with the policy kept within the container's limit: the swap changes the
     * entry, so the builder checks its permissions again. A second account of an integration is {@link addIntegrationAccount}.
     */
    const setIntegrationConnection = useCallback(
        (target: GatewayConnectionTarget, connectionSlug: string) => {
            const index = findGatewayConnectionIndex(tools, target)
            const existing = index >= 0 ? parseGatewayConnection(tools[index]) : null
            setTools(
                upsertGatewayConnection(tools, {
                    ...target,
                    connection: connectionSlug,
                    permissions: existing?.permissions
                        ? clampGatewayPermissions(existing.permissions, allowedPermissions)
                        : defaultIntegrationPermissions(allowedPermissions),
                }),
            )
        },
        [tools, integrationRows, setTools, allowedPermissions],
    )

    /**
     * Add another account of an integration the agent already has, under the name `account`. The
     * existing entry that names no account gets `existingAccount`, so every entry has one.
     */
    const addIntegrationAccount = useCallback(
        (
            target: GatewayConnectionTarget & {account: string},
            connectionSlug: string,
            existingAccount?: string,
        ) =>
            setTools(
                addGatewayConnectionAccount(
                    tools,
                    {
                        ...target,
                        connection: connectionSlug,
                        permissions: defaultIntegrationPermissions(allowedPermissions),
                    },
                    existingAccount,
                    allowedPermissions,
                ),
            ),
        [tools, setTools, allowedPermissions],
    )

    /**
     * Add an integration that uses each person's own sign-in. When the integration already has
     * shared entries, this adds a per-person entry next to them, with no account name yet: it has
     * no connection name to take one from, so the author names it in its view, and auto-save
     * waits for that name. An integration holds at most one per-person entry, so a second one
     * changes nothing.
     */
    const addPersonalIntegration = useCallback(
        (target: GatewayConnectionTarget, existingAccount?: string) => {
            const siblings = integrationRowsOf(integrationRows, target)
            if (siblings.some((row) => row.entry?.accountSource === "user")) return
            if (siblings.some((row) => row.entry)) {
                setTools(
                    addGatewayConnectionAccount(
                        tools,
                        {
                            provider: target.provider,
                            integration: target.integration,
                            connection: "",
                            accountSource: "user",
                            permissions: defaultIntegrationPermissions(allowedPermissions),
                        },
                        existingAccount,
                        allowedPermissions,
                    ),
                )
                return
            }
            const index = findGatewayConnectionIndex(tools, target)
            const existing = index >= 0 ? parseGatewayConnection(tools[index]) : null
            setTools(
                upsertGatewayConnection(tools, {
                    ...target,
                    connection: "",
                    accountSource: "user",
                    permissions: existing?.permissions
                        ? clampGatewayPermissions(existing.permissions, allowedPermissions)
                        : defaultIntegrationPermissions(allowedPermissions),
                }),
            )
        },
        [tools, integrationRows, setTools, allowedPermissions],
    )

    /** The view's Owner and "Shared account" choice: a project connection, or each person's own. */
    const setIntegrationSource = useCallback(
        (target: GatewayConnectionTarget, source: GatewayConnectionSource) =>
            setTools(setGatewayConnectionSource(tools, target, source)),
        [tools, setTools],
    )

    /** The view's "Account name" field. The caller checks the name first. */
    const setIntegrationAccountName = useCallback(
        (target: GatewayConnectionTarget, account: string) =>
            setTools(setGatewayConnectionAccountName(tools, target, account)),
        [tools, setTools],
    )

    const setIntegrationPermissions = useCallback(
        (target: GatewayConnectionTarget, permissions: GatewayConnectionPermissions) =>
            setTools(setGatewayConnectionPermissions(tools, target, permissions)),
        [tools, setTools],
    )

    const setIntegrationToolPermission = useCallback(
        (target: GatewayConnectionTarget, toolKey: string, permission: GatewayPermission) => {
            const index = findGatewayConnectionIndex(tools, target)
            const current = index >= 0 ? parseGatewayConnection(tools[index]) : null
            if (!current || !toolKey) return
            setTools(
                setGatewayConnectionPermissions(
                    tools,
                    target,
                    mergeToolPermission(current.permissions, toolKey, permission),
                ),
            )
        },
        [tools, setTools],
    )

    /** Fold an integration's legacy entries into one connection entry. An author action only —
     *  never a page load, so viewing an untouched agent never rewrites it. */
    const migrateIntegrationEntries = useCallback(
        (target: GatewayConnectionTarget) => {
            const next = migrateIntegration(tools, target)
            if (next) setTools(next)
        },
        [tools, setTools],
    )

    return {
        tools,
        integrationRows,
        setIntegrationConnection,
        addIntegrationAccount,
        addPersonalIntegration,
        setIntegrationSource,
        setIntegrationAccountName,
        setIntegrationPermissions,
        setIntegrationToolPermission,
        migrateIntegrationEntries,
    }
}
