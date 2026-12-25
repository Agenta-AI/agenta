import {useMemo} from "react"

import {useT} from "@agenta/i18n"
import headerCatalog from "@agenta/i18n/catalogs/playground.agentHeader"
// The lean subpath: the `state` barrel is heavier.
import {
    agentAutoCommitStatusAtomFamily,
    flushAgentAutoCommitAtom,
    type AgentAutoCommitStatus,
} from "@agenta/playground/agent-auto-commit"
import type {PaneSaveStatus} from "@agenta/ui/pane"
import {atom, useAtomValue, useSetAtom} from "jotai"

/** What needs attention first: one failed save is not hidden by another agent's running save. */
const ATTENTION: readonly AgentAutoCommitStatus[] = ["error", "saving"]

/**
 * The auto-save of the agent drafts a pane holds, as its bar and its toast show it. A pane with
 * tabs passes the revision of each tab it opened, so a save that fails behind another tab shows.
 */
export const useConfigSaveStatus = (revisionIds: readonly (string | null)[]): PaneSaveStatus => {
    const t = useT(headerCatalog)
    const key = revisionIds.filter(Boolean).join("\n")
    const {statusAtom, retryAtom} = useMemo(() => {
        const ids = key ? key.split("\n") : []
        return {
            statusAtom: atom((get): AgentAutoCommitStatus => {
                const held = ids.map((id) => get(agentAutoCommitStatusAtomFamily(id)))
                return ATTENTION.find((status) => held.includes(status)) ?? "idle"
            }),
            retryAtom: atom(null, (get, set) => {
                for (const revisionId of ids)
                    if (get(agentAutoCommitStatusAtomFamily(revisionId)) === "error")
                        void set(flushAgentAutoCommitAtom, {revisionId})
            }),
        }
    }, [key])
    const status = useAtomValue(statusAtom)
    const retry = useSetAtom(retryAtom)
    const reason = t("playground.agentHeader.couldNotSave")
    return useMemo<PaneSaveStatus>(() => {
        switch (status) {
            case "idle":
                return {kind: "saved"}
            case "saving":
                return {kind: "saving"}
            case "error":
                return {kind: "failed", reason, onRetry: retry}
        }
    }, [status, reason, retry])
}
