import type {ReactNode} from "react"

import {useAutomations} from "@agenta/automation-ui"
import {useT} from "@agenta/i18n"
import chatMobileTurnCatalog from "@agenta/i18n/catalogs/chat.mobileTurn"

import {EntityMentionCard} from "./EntityMentionCard"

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
                          meta: automation.isActive
                              ? t("chat.mobileTurn.entityAutomationOn")
                              : t("chat.mobileTurn.entityAutomationPaused"),
                          updatedAt: automation.updatedAt,
                      }
                    : isLoading
                      ? {state: "loading"}
                      : {state: "error"}
            }
        />
    )
}
