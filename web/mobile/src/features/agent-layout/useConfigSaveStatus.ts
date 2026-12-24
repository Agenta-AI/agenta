import {useMemo} from "react"

import {useT} from "@agenta/i18n"
import headerCatalog from "@agenta/i18n/catalogs/playground.agentHeader"
// The lean subpath: the `state` barrel is heavier.
import {
    agentAutoCommitErrorAtomFamily,
    agentAutoCommitStatusAtomFamily,
    flushAgentAutoCommitAtom,
} from "@agenta/playground/agent-auto-commit"
import type {PaneSaveStatus} from "@agenta/ui/pane"
import {useAtomValue, useSetAtom} from "jotai"

/** The auto-save of an agent's draft, as the pane bar shows it. */
export const useConfigSaveStatus = (revisionId: string | null): PaneSaveStatus => {
    const t = useT(headerCatalog)
    const key = revisionId ?? ""
    const status = useAtomValue(agentAutoCommitStatusAtomFamily(key))
    const error = useAtomValue(agentAutoCommitErrorAtomFamily(key))
    const retry = useSetAtom(flushAgentAutoCommitAtom)
    const reason = error ?? t("playground.agentHeader.couldNotSave")
    return useMemo<PaneSaveStatus>(() => {
        switch (status) {
            case "idle":
                return {kind: "saved"}
            case "saving":
                return {kind: "saving"}
            case "error":
                return {
                    kind: "failed",
                    reason,
                    onRetry: () => void retry({revisionId: key}),
                }
        }
    }, [status, reason, retry, key])
}
