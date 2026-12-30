import {useMemo} from "react"

import {useT} from "@agenta/i18n"
import automationsScreensCatalog from "@agenta/i18n/catalogs/automations.screens"
import {errorStatus} from "@agenta/shared/utils"
import type {PaneLoad} from "@agenta/ui/pane"

import type {Automation} from "./automationModel"
import {useAutomations} from "./useAutomations"

/** One automation as the lists have it, to read only. Null: it was deleted. */
export const useSavedAutomation = (automationId: string): PaneLoad<Automation | null> => {
    const t = useT(automationsScreensCatalog)
    const {automations, isLoading, failed, retrying, error, refetch, resolveAgentId} =
        useAutomations()
    return useMemo(() => {
        const row = automations.find(({id}) => id === automationId)
        if (row)
            return {
                kind: "ready",
                value: {...row, agentId: resolveAgentId(row.agentId) ?? row.agentId},
            }
        if (errorStatus(error) === 403) return {kind: "no-access"}
        if (failed)
            return {
                kind: "error",
                title: t("automations.screens.loadOneFailed"),
                onRetry: refetch,
                retrying,
            }
        if (isLoading) return {kind: "loading"}
        return {kind: "ready", value: null}
    }, [automationId, automations, error, failed, isLoading, retrying, refetch, resolveAgentId, t])
}
