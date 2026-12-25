import {useMemo} from "react"

import {useT} from "@agenta/i18n"
import automationsScreensCatalog from "@agenta/i18n/catalogs/automations.screens"
import type {PaneLoad} from "@agenta/ui/pane"

import type {Automation} from "./automationModel"
import {errorStatus} from "./lib/errorStatus"
import {useAutomations} from "./useAutomations"

/** One automation as the lists have it, to read only. Null: it was deleted. */
export const useSavedAutomation = (automationId: string): PaneLoad<Automation | null> => {
    const t = useT(automationsScreensCatalog)
    const {automations, isLoading, isFetching, error, refetch, resolveAgentId} = useAutomations()
    return useMemo(() => {
        const row = automations.find(({id}) => id === automationId)
        if (row)
            return {
                kind: "ready",
                value: {...row, agentId: resolveAgentId(row.agentId) ?? row.agentId},
            }
        if (isLoading) return {kind: "loading"}
        if (!error) return {kind: "ready", value: null}
        if (errorStatus(error) === 403) return {kind: "no-access"}
        return {
            kind: "error",
            title: t("automations.screens.loadOneFailed"),
            onRetry: refetch,
            retrying: isFetching,
        }
    }, [automationId, automations, error, isFetching, isLoading, refetch, resolveAgentId, t])
}
