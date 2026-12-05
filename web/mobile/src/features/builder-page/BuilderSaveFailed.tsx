import {useT} from "@agenta/i18n"
import headerCatalog from "@agenta/i18n/catalogs/playground.agentHeader"
// The lean subpath: the `state` barrel is heavier.
import {
    agentAutoCommitErrorAtomFamily,
    agentAutoCommitStatusAtomFamily,
    flushAgentAutoCommitAtom,
} from "@agenta/playground/agent-auto-commit"
import {SimpleTooltip} from "@agenta/ui/composed"
import {Button} from "@agenta/ui/ui"
import {WarningCircle} from "@phosphor-icons/react"
import {useAtomValue, useSetAtom} from "jotai"

/**
 * Lives in the chat header so it shows while the Configuration tab is closed. Not
 * `AgentRevisionStatus`: that one pulls the version history, which this page does not load.
 */
export const BuilderSaveFailed = ({revisionId}: {revisionId: string}) => {
    const t = useT(headerCatalog)
    const failed = useAtomValue(agentAutoCommitStatusAtomFamily(revisionId)) === "error"
    const error = useAtomValue(agentAutoCommitErrorAtomFamily(revisionId))
    const retrySave = useSetAtom(flushAgentAutoCommitAtom)
    if (!failed) return null
    return (
        <SimpleTooltip
            title={t("playground.agentHeader.tipFailed", {
                error: error ?? t("playground.agentHeader.couldNotSave"),
            })}
        >
            <Button
                variant="ghost"
                size="compact"
                aria-label={t("playground.agentHeader.retrySaving")}
                onClick={() => void retrySave({revisionId})}
                className="shrink-0 gap-1.5 text-meta text-muted-foreground"
            >
                <WarningCircle size={12} className="shrink-0 text-destructive" />
                <span>{t("playground.agentHeader.notSaved")}</span>
            </Button>
        </SimpleTooltip>
    )
}
