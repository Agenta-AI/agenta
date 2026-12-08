import type {ReactNode} from "react"

import {useAutomations} from "@agenta/automation-ui"
import {formatDate, useT} from "@agenta/i18n"
import chatMobileTurnCatalog from "@agenta/i18n/catalogs/chat.mobileTurn"

import {EntityMentionCard} from "./EntityMentionCard"
import {updatedFact} from "./entityMentionKinds"

/** An automation chip's hover card, from the project's automations. */
export const AutomationMentionDetails = ({
    automationId,
    mark,
    fallbackName,
    onOpen,
}: {
    automationId: string
    mark: ReactNode
    fallbackName: string
    onOpen: () => void
}) => {
    const t = useT(chatMobileTurnCatalog)
    const {automations, isLoading} = useAutomations()
    const automation = automations.find((candidate) => candidate.id === automationId)
    return (
        <EntityMentionCard
            kind="automation"
            mark={mark}
            fallbackName={fallbackName}
            onOpen={onOpen}
            details={
                automation
                    ? {
                          state: "ready",
                          name: automation.name || fallbackName,
                          description: automation.description,
                          facts: [
                              automation.isActive
                                  ? t("chat.mobileTurn.entityAutomationOn")
                                  : t("chat.mobileTurn.entityAutomationPaused"),
                              ...updatedFact(automation.updatedAt, t, (date) =>
                                  formatDate(date, {dateStyle: "medium"}),
                              ),
                          ],
                      }
                    : isLoading
                      ? {state: "loading"}
                      : {state: "error"}
            }
        />
    )
}
