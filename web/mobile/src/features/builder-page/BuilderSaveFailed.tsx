import {useT} from "@agenta/i18n"
import headerCatalog from "@agenta/i18n/catalogs/playground.agentHeader"
// The lean subpath, as the chat's approval grant uses it: the `state` barrel is heavier.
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
 * The builder's failed save, and its retry. A change to the builder's own configuration (the
 * approval card's "Always auto-approve", or the Configuration tab) saves at once; when that save
 * fails, this says so in the chat header, so it shows while the Configuration tab is closed.
 *
 * The same state and retry as the session header's save status (`AgentRevisionStatus`), which
 * this page does not load: it pulls the version history. Nothing shows while the save is fine.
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
