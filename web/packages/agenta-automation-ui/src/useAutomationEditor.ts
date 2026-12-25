import {useCallback, useMemo} from "react"

import type {TriggerSubscription} from "@agenta/entities/gatewayTrigger"
import {createT, useT} from "@agenta/i18n"
import automationsEditorCatalog from "@agenta/i18n/catalogs/automations.editor"
import automationsScreensCatalog from "@agenta/i18n/catalogs/automations.screens"
import {errorStatus} from "@agenta/shared/utils"
import type {PaneLoad} from "@agenta/ui/pane"

import {buildAutomationEdit} from "./automationEdit"
import type {AgentFact} from "./AutomationFacts"
import {agentBindingLookup, agentLabel, useAutomationText, type Automation} from "./automationModel"
import {useAutomationRowActions} from "./list/useAutomationRowActions"
import {lacksFilters, useBoundEvent} from "./pickers/eventConfig"
import {useAutomation} from "./useAutomation"
import {useAutomationDraft} from "./useAutomationDraft"
import {useAutomations} from "./useAutomations"
import {useToastedAction} from "./useToastedAction"

const tNow = createT(automationsEditorCatalog)

export interface OpenAutomation {
    /** The saved row: its name, its state and its runs. */
    automation: Automation
    /** The saved row with the unsaved settings written over it: what the fields show. */
    preview: Automation
    /** The agent of the unsaved settings. */
    agent: AgentFact
}

const NO_AUTOMATION = {kind: "schedule", connectionId: null, eventKey: null} as const

/**
 * One saved automation, ready to edit.
 *
 * Its kind comes from the two lists: a link carries only an id. The listed row stands in while the
 * automation's own read runs. The settings are one draft that leaves on Save; the name and the
 * switch save at once.
 */
export const useAutomationEditor = (automationId: string) => {
    const t = useT(automationsScreensCatalog)
    const {
        automations,
        isLoading: listLoading,
        failed: listFailed,
        retrying,
        error: listError,
        refetch,
        agentNames,
        agentsReady,
        resolveAgentId,
        bindingFailed,
    } = useAutomations()
    const listed = useMemo(
        () => automations.find((candidate) => candidate.id === automationId),
        [automations, automationId],
    )
    // Inert until the kind is known.
    const {automation: fetched, edit} = useAutomation(
        listed ? automationId : undefined,
        listed?.kind ?? "schedule",
    )
    const row = fetched ?? listed ?? null
    const bound = row ? agentBindingLookup(row.raw.data?.references) : null
    // The draft seeds from this row, so it waits for the workflow id behind the binding.
    const automation = useMemo(() => {
        if (!row || (bound && resolveAgentId(bound.id) === null)) return null
        return {...row, agentId: resolveAgentId(row.agentId) ?? row.agentId}
        // `bound` is read off `row`.
    }, [row, resolveAgentId])

    const draft = useAutomationDraft(automation, edit)
    const {preview} = draft
    const event = useBoundEvent(preview ?? NO_AUTOMATION)
    // Only a new event can lack them: an old automation keeps saving as it did.
    const filtersMissing =
        preview !== null &&
        preview.eventKey !== automation?.eventKey &&
        lacksFilters(event, (preview.raw as TriggerSubscription).data?.trigger_config ?? undefined)
    const text = useAutomationText()

    const agent = useMemo<AgentFact>(() => {
        const id = preview?.agentId ?? null
        if (!id) return {kind: "none"}
        const name = agentLabel(id, agentNames.get(id)?.trim() || null, agentsReady)
        return name ? {kind: "named", name} : {kind: "loading"}
        // The label is text: it is built again when the language changes.
    }, [agentNames, agentsReady, preview?.agentId, text])

    const load = ((): PaneLoad<OpenAutomation | null> => {
        if (automation && preview) return {kind: "ready", value: {automation, preview, agent}}
        const failure: PaneLoad<never> = {
            kind: "error",
            title: t("automations.screens.loadOneFailed"),
            onRetry: refetch,
            retrying,
        }
        if (row) return bound && bindingFailed(bound.id) ? failure : {kind: "loading"}
        if (errorStatus(listError) === 403) return {kind: "no-access"}
        if (listFailed) return failure
        if (listLoading) return {kind: "loading"}
        // Both lists answered and neither has it: it was deleted.
        return {kind: "ready", value: null}
    })()

    const act = useToastedAction()
    const rename = useCallback(
        async (name: string) => {
            if (!automation) return false
            return act(
                async () => {
                    if (!(await edit(buildAutomationEdit(automation, {name})))) throw new Error()
                },
                {
                    id: `automation-name-${automation.id}`,
                    failed: tNow("automations.editor.renameFailed"),
                },
            )
        },
        [act, automation, edit],
    )
    const {setActive} = useAutomationRowActions()

    return {load, rename, setActive, filtersMissing, ...draft}
}

export type AutomationEditor = ReturnType<typeof useAutomationEditor>
