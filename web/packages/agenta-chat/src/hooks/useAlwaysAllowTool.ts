import {useCallback, useMemo, useRef} from "react"

import {projectPermissionAtomFamily} from "@agenta/entities/access"
import {workflowMolecule} from "@agenta/entities/workflow"
import {
    findGrantTarget,
    grantTargetAllowed,
    grantTargetKey,
    withGrantTargetAllowed,
    type ApprovalGateRef,
    type GrantTarget,
} from "@agenta/entity-ui/tool-permission"
import {createT} from "@agenta/i18n"
import chatSlashCommandsCatalog from "@agenta/i18n/catalogs/chat.slashCommands"
// The lean subpath: the `state` barrel would pull the whole playground into the chat bundle.
import {flushAgentAutoCommitAtom} from "@agenta/playground/agent-auto-commit"
import {draftConfigChangeSignalAtom} from "@agenta/shared/state"
import {useAtomValue, useSetAtom} from "jotai"

import {resolveToolDisplay} from "../skin/registry"

export interface ToolGrantInfo {
    /** The gate maps to a configuration field that holds its own permission, and the viewer may edit it. */
    eligible: boolean
    /** That field already lets the tool run unasked — the affordance would be a no-op, so hide it. */
    alreadyAllowed: boolean
}

const INELIGIBLE: ToolGrantInfo = {eligible: false, alreadyAllowed: false}

/** The edit right the checkbox needs: the grant is a write to the agent's configuration. */
const EDIT_WORKFLOWS = "edit_workflows"

interface AppliedPermission {
    toolName: string
    target: GrantTarget
}

/**
 * Apply one permission flip per gate onto a SINGLE evolving `parameters`, so a batch lands as one
 * write. Each `with*` helper returns a whole new object, so applying them against the same base
 * would keep only the last tool. Gates with no field (client tools, an MCP tool whose approval
 * does not name its server) are skipped, and two gates that resolve to one field write it once.
 */
export function foldPermissions(
    parameters: Record<string, unknown> | null,
    gates: ApprovalGateRef[],
    allowed: boolean,
    isStatic = false,
): {next: Record<string, unknown> | null; applied: AppliedPermission[]} {
    let next = parameters
    const applied: AppliedPermission[] = []
    const seen = new Set<string>()
    for (const gate of gates) {
        const target = findWritableTarget(next, gate, isStatic)
        if (!target) continue
        const key = grantTargetKey(target)
        if (seen.has(key)) continue
        seen.add(key)
        const step = withGrantTargetAllowed(next, target, allowed)
        if (!step) continue
        next = step
        applied.push({toolName: gate.toolName, target})
    }
    return {next, applied}
}

/**
 * The gate's target, when a save keeps it. A static agent (the builder) can be granted only its
 * Agenta tools: the server drops a harness rule, and refuses `allow` on a project's integration or
 * MCP server, because the builder runs for every member.
 */
function findWritableTarget(
    parameters: unknown,
    gate: ApprovalGateRef,
    isStatic: boolean,
): GrantTarget | null {
    const target = findGrantTarget(parameters, gate)
    return target && !(isStatic && target.kind !== "agentaToolsEntry") ? target : null
}

/** The config section a target surfaces in, so it can pulse: Integrations, MCP servers, or
 *  Advanced (Agenta tools and the harness rules both live there). */
const sectionOf = (target: GrantTarget): "tools" | "mcp" | "advanced" => {
    if (target.kind === "connectionPolicy" || target.kind === "entryPermission") return "tools"
    return target.kind === "mcpPolicy" ? "mcp" : "advanced"
}

/**
 * "Always auto-approve" for the approval card.
 *
 * Writes `allow` into the configuration field that holds the approved tool's own permission (see
 * `findGrantTarget`: the `agenta_tools` entry, a gateway connection policy, a tool entry's
 * `permission`, an MCP server's per-tool policy, or a harness rule), then saves the configuration
 * at once, so the next session and every trigger use it. `revoke` puts the tool back to asking:
 * it writes `ask` into the same field (an MCP tool keeps its entry, now `ask`, and the other tools
 * of that server keep their answer), or removes the harness rule. It is not an undo of the grant:
 * a value the field held before the grant, other than `ask`, is not restored.
 *
 * Offered only to a viewer with `edit_workflows`: anyone else's write would fail to save. The
 * builder chat uses the same path, with the builder's own revision as `entityId`.
 *
 * On grant a draft-change signal marks the config section the change landed in, so it pulses.
 */
const tNow = createT(chatSlashCommandsCatalog)

export function useAlwaysAllowTool(entityId?: string) {
    const config = useAtomValue(
        useMemo(() => workflowMolecule.selectors.configuration(entityId ?? ""), [entityId]),
    )
    const canEdit = useAtomValue(projectPermissionAtomFamily(EDIT_WORKFLOWS))
    const isStatic = Boolean(
        useAtomValue(useMemo(() => workflowMolecule.selectors.data(entityId ?? ""), [entityId]))
            ?.flags?.is_static,
    )
    // Latest config for a deferred revoke, so it never reverts against a stale snapshot.
    const configRef = useRef(config)
    configRef.current = config
    const setConfiguration = useSetAtom(workflowMolecule.actions.updateConfiguration)
    const flushAutoCommit = useSetAtom(flushAgentAutoCommitAtom)
    // Marks the config section this grant lands in so it can pulse for attention — the user
    // acted here in the dock, but the write shows up over in the (maybe off-screen) config pane.
    const raiseDraftSignal = useSetAtom(draftConfigChangeSignalAtom)

    const infoFor = useCallback(
        (gate: ApprovalGateRef): ToolGrantInfo => {
            if (!entityId || !canEdit) return INELIGIBLE
            const target = findWritableTarget(config, gate, isStatic)
            if (!target) return INELIGIBLE
            return {eligible: true, alreadyAllowed: grantTargetAllowed(config, target)}
        },
        [entityId, canEdit, config, isStatic],
    )

    /** Write `next` and save it now, not after the auto-save pause. */
    const writeAndSave = useCallback(
        (revisionId: string, next: Record<string, unknown>) => {
            setConfiguration(revisionId, next)
            void flushAutoCommit({revisionId})
        },
        [setConfiguration, flushAutoCommit],
    )

    // Inverse of grant: put the tools back to asking. Reads the LATEST config (ref).
    const revokeMany = useCallback(
        (gates: ApprovalGateRef[]): string[] => {
            if (!entityId || !canEdit) return []
            // One folded write: each `with*` returns a whole new `parameters`, so N separate
            // `setConfiguration` calls in a tick would each build on the same stale base.
            const {next, applied} = foldPermissions(configRef.current, gates, false, isStatic)
            if (!applied.length || !next) return []
            writeAndSave(entityId, next)
            return applied.map((entry) => entry.toolName)
        },
        [entityId, canEdit, isStatic, writeAndSave],
    )
    const revoke = useCallback(
        (gate: ApprovalGateRef): boolean => revokeMany([gate]).length > 0,
        [revokeMany],
    )

    const grantMany = useCallback(
        (gates: ApprovalGateRef[]): string[] => {
            if (!entityId || !canEdit) return []
            const {next, applied} = foldPermissions(config, gates, true, isStatic)
            if (!applied.length || !next) return []
            writeAndSave(entityId, next)
            const granted = applied.map((entry) => entry.toolName)
            raiseDraftSignal({
                revisionId: entityId,
                sectionKeys: [...new Set(applied.map((entry) => sectionOf(entry.target)))],
                origin: "approval-dock",
                summary:
                    granted.length > 1
                        ? tNow("chat.slashCommands.alwaysAllowMany", {count: granted.length})
                        : tNow("chat.slashCommands.alwaysAllowOne", {name: granted[0]}),
                // Friendly display (matches the approval card) — a gateway tool's raw name is a slug.
                label:
                    granted.length > 1
                        ? tNow("chat.slashCommands.toolsCount", {count: granted.length})
                        : resolveToolDisplay(granted[0]).activity.running,
                toolNames: granted,
                at: Date.now(),
            })
            return granted
        },
        [entityId, canEdit, config, isStatic, writeAndSave, raiseDraftSignal],
    )
    const grant = useCallback(
        (gate: ApprovalGateRef): boolean => grantMany([gate]).length > 0,
        [grantMany],
    )
    return {infoFor, grant, grantMany, revoke, revokeMany}
}
