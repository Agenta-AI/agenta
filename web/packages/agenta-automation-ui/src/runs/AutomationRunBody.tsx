import type {ReactNode} from "react"

import type {TriggerDelivery} from "@agenta/entities/gatewayTrigger"
import {useT} from "@agenta/i18n"
import automationsEditorCatalog from "@agenta/i18n/catalogs/automations.editor"
import automationsModelCatalog from "@agenta/i18n/catalogs/automations.model"
import {Banner, EmptyBlock, IconTile, ItemHero} from "@agenta/ui/composed"
import {ChatCircleDots, Play} from "@phosphor-icons/react"

import {AutomationRunStatusBadge} from "../AutomationRunStatusBadge"
import {
    runDuration,
    runError,
    runLabel,
    runSessionId,
    runSkipReason,
    runWhenLabel,
} from "../runModel"

/** One run: what it was, how it ended, and its chat. */
export const AutomationRunBody = ({
    run,
    renderChat,
}: {
    run: TriggerDelivery
    /** The host's chat surface, read only. It fills its place and scrolls by itself. */
    renderChat: (sessionId: string) => ReactNode
}) => {
    const t = useT(automationsEditorCatalog, automationsModelCatalog)
    const sessionId = runSessionId(run)
    const took = runDuration(run)
    const skipped = runSkipReason(run)
    const problem = sessionId || skipped ? null : runError(run)
    return (
        <div className="flex min-h-0 flex-1 flex-col">
            <div className="flex shrink-0 flex-col gap-4 px-4 pt-3">
                <ItemHero
                    mark={
                        <IconTile size={40}>
                            <Play />
                        </IconTile>
                    }
                    title={runLabel(run)}
                    status={<AutomationRunStatusBadge delivery={run} />}
                    meta={
                        [
                            runWhenLabel(run),
                            took ? t("automations.editor.took", {duration: took}) : "",
                        ]
                            .filter(Boolean)
                            .join(" · ") || undefined
                    }
                />
                {skipped ? <Banner tone="warning">{skipped}</Banner> : null}
                {problem ? <Banner tone="destructive">{problem}</Banner> : null}
            </div>
            {sessionId ? (
                <div className="flex min-h-0 flex-1 flex-col">{renderChat(sessionId)}</div>
            ) : (
                <EmptyBlock
                    icon={<ChatCircleDots />}
                    title={t("automations.editor.noConversation")}
                    description={skipped ? undefined : t("automations.editor.noConversationBody")}
                />
            )}
        </div>
    )
}
