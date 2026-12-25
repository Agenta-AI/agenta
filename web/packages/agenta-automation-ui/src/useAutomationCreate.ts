import {useCallback, useMemo, useRef, useState} from "react"

import {type TriggerSchedule, type TriggerSubscription} from "@agenta/entities/gatewayTrigger"
import {
    agentWorkflowsListQueryStateAtom,
    workflowLatestRevisionQueryAtomFamily,
    workflowVariantsListQueryStateAtomFamily,
    type Workflow,
} from "@agenta/entities/workflow"
import {buildTriggerReferences} from "@agenta/entity-ui/gatewayTrigger"
import {useT} from "@agenta/i18n"
import automationsEditorCatalog from "@agenta/i18n/catalogs/automations.editor"
import {useAtomValue} from "jotai"

import {
    buildAutomationCreate,
    SCHEDULE_EVENT_KEY,
    type AutomationReferences,
} from "./automationEdit"
import {
    generatedAutomationLabel,
    generatedAutomationName,
    type Automation,
    type AutomationKind,
} from "./automationModel"
import {errorStatus} from "./lib/errorStatus"
import {boundEventName, lacksFilters, useBoundEvent} from "./pickers/eventConfig"
import {type EventSelection} from "./pickers/EventPickerPanel"
import {useAutomation} from "./useAutomation"

/** Weekdays at 09:00 UTC — the cadence a blank draft opens on. */
// The comma form, not "1-5": cronToBuilder parses a plain int list, so a range comes back
// unrepresentable and the builder falls through to the raw expression.
export const DEFAULT_CRON = "0 9 * * 1,2,3,4,5"

/**
 * The name a new automation is saved under: the name the user typed, else the default the
 * heading shows.
 *
 * An event automation is called by its event ("New Zendesk ticket"), as the catalog names it:
 * that is the one fact that tells it from its neighbours. Until the event's catalog entry has
 * loaded, and for a schedule, the generated "Weekdays at 09:00 UTC — Agent" name stands.
 */
export function defaultAutomationName({
    typed,
    preview,
    agentName,
    eventName,
}: {
    typed: string
    preview: Automation
    agentName: string | null
    eventName: string
}): string {
    if (typed.trim()) return typed.trim()
    if (preview.kind === "event" && preview.eventKey && eventName) return eventName
    return generatedAutomationName(preview, agentName)
}

/** The id a draft carries: it has none, and the field components key off `automation.id`. */
export const DRAFT_ID = "new"

/** Everything a draft carries before it becomes a row. */
export interface AutomationDraft {
    name: string
    /** Sent on create; the draft never renders a description line of its own. */
    description: string
    kind: AutomationKind
    /** Schedules only — the 5-field UTC cron expression. */
    cron: string
    agentId: string | null
    inputsFields: Record<string, unknown>
    /** Event drafts only — what the "Runs when" event panel handed back. */
    connectionId: string | null
    eventKey: string | null
    triggerConfig?: Record<string, unknown>
    /** Event drafts only — whether the event data is added to the agent's message. */
    includeEvent: boolean
}

/** What a press on "Create automation" came to. */
export type AutomationCreateResult =
    | {kind: "created"; id: string}
    /** The fields say what is missing or refused. */
    | {kind: "refused"}
    | {kind: "failed"}

/**
 * A new automation, before it exists — the state a create surface needs, with no view attached.
 *
 * It answers once what a valid new automation is. The caller owns what happens after `create`
 * resolves.
 */
export const useAutomationCreate = ({
    defaultKind = "schedule",
    defaultAgentId = null,
    defaultAgentName = null,
    defaultReferences,
    defaultEvent,
}: {
    /** The event picked in the catalog before the form opened. */
    defaultEvent?: EventSelection
    /** Which half of the "Runs when" control the draft opens on. */
    defaultKind?: AutomationKind
    /** Pre-bound agent: an agent's pane opens this knowing whose automation it is. */
    defaultAgentId?: string | null
    /**
     * The pre-bound agent's name. The agents list may not have loaded when the form opens, so
     * the host passes the label it already has rather than leaving the generated name to fall
     * back to "Untitled automation".
     */
    defaultAgentName?: string | null
    /**
     * References as the host already has them (an agent's own, from its open revision). When
     * absent they are derived from the picked agent, which is what the app's own screen does.
     */
    defaultReferences?: AutomationReferences
} = {}) => {
    const t = useT(automationsEditorCatalog)
    // Seeded once, so a later change never overwrites what has been typed since. The seed is
    // also what `dirty` compares against.
    const [initialDraft] = useState<AutomationDraft>(() => ({
        // Blank, so a create surface opens on an empty, focused name field rather than on a
        // placeholder the user has to clear first.
        name: "",
        description: "",
        kind: defaultKind,
        cron: DEFAULT_CRON,
        agentId: defaultAgentId,
        inputsFields: {},
        connectionId: defaultEvent?.connectionId ?? null,
        eventKey: defaultEvent?.eventKey ?? null,
        triggerConfig: defaultEvent?.triggerConfig,
        includeEvent: true,
    }))
    const [draft, setDraft] = useState(initialDraft)
    // A real difference from the seed: opening the form, or undoing an edit, is not a change.
    const dirty = JSON.stringify(draft) !== JSON.stringify(initialDraft)
    const saving = useRef(false)

    const agentsQuery = useAtomValue(agentWorkflowsListQueryStateAtom)
    const agentName = useMemo(() => {
        const agents: Workflow[] = agentsQuery.data ?? []
        const agent = agents.find((candidate) => candidate.id === draft.agentId)
        return agent?.name || agent?.slug || defaultAgentName || null
    }, [agentsQuery.data, defaultAgentName, draft.agentId])

    // "Latest" binds the agent's VARIANT so the newest revision resolves at run time. The variant
    // comes from the latest revision itself rather than from "the agent happens to have exactly
    // one": an agent with two variants used to bind the artifact alone, which leaves the backend
    // to pick, and an artifact-only binding is how an automation ends up running an old revision.
    const latestRevision = useAtomValue(workflowLatestRevisionQueryAtomFamily(draft.agentId ?? ""))
    const variants = useAtomValue(workflowVariantsListQueryStateAtomFamily(draft.agentId ?? ""))
    const references = useMemo(() => {
        if (defaultReferences) return defaultReferences
        if (!draft.agentId) return undefined
        const only = variants.data.length === 1 ? variants.data[0] : null
        return buildTriggerReferences({
            mode: "latest",
            workflowId: draft.agentId,
            variantId: latestRevision.data?.workflow_variant_id ?? only?.id ?? null,
            revisionId: null,
            family: "application",
        })
    }, [defaultReferences, draft.agentId, latestRevision.data?.workflow_variant_id, variants.data])

    // The field components read an `Automation`, which is the shape a saved row has. A draft is
    // that shape with nothing behind it — same fields, same labels, no fetch.
    const preview = useMemo<Automation>(() => {
        // Kind-aware, because the event panel prefills its filters off `raw.data.trigger_config`:
        // a schedule-shaped stand-in would drop them every time the overlay reopens.
        const raw: TriggerSchedule | TriggerSubscription =
            draft.kind === "schedule"
                ? {
                      data: {
                          event_key: SCHEDULE_EVENT_KEY,
                          schedule: draft.cron,
                          inputs_fields: draft.inputsFields,
                      },
                  }
                : {
                      connection_id: draft.connectionId ?? "",
                      data: {
                          event_key: draft.eventKey ?? "",
                          trigger_config: draft.triggerConfig,
                          inputs_fields: draft.inputsFields,
                          include_event: draft.includeEvent,
                      },
                  }
        return {
            id: DRAFT_ID,
            kind: draft.kind,
            name: draft.name,
            // Never rendered on a draft — the title stands alone until the row exists.
            description: "",
            agentId: draft.agentId,
            isActive: true,
            cron: draft.cron,
            eventKey: draft.eventKey,
            connectionId: draft.connectionId,
            updatedAt: null,
            raw,
        }
    }, [draft])

    // The picked event's name: an unnamed event automation is saved under it, and the heading
    // shows it (see `defaultAutomationName`).
    const event = useBoundEvent(preview)
    const eventName = boundEventName(event)
    const filtersMissing = lacksFilters(event, draft.triggerConfig)

    // What is still missing, by field, so the screen can point at each one rather than at the
    // button. Both fields can be missing at once; a reader who sees only the first fixes it and
    // is then told about the second, which is the form equivalent of being sent back twice.
    const missing = useMemo(
        () => ({
            agent: !draft.agentId,
            runsWhen:
                draft.kind === "schedule"
                    ? draft.cron.trim()
                        ? null
                        : ("schedule" as const)
                    : !draft.connectionId || !draft.eventKey
                      ? ("event" as const)
                      : filtersMissing
                        ? ("filters" as const)
                        : null,
            // The instruction is stored under the key the agent reads, which only its latest
            // revision says. Created before that, it lands under "message" and a chat agent
            // runs with no message.
            instruction:
                !draft.agentId || latestRevision.data
                    ? null
                    : latestRevision.isPending
                      ? ("loading" as const)
                      : ("failed" as const),
        }),
        [
            draft.agentId,
            draft.connectionId,
            draft.cron,
            draft.eventKey,
            draft.kind,
            filtersMissing,
            latestRevision.data,
            latestRevision.isPending,
        ],
    )
    const blocked = missing.agent || missing.runsWhen !== null || missing.instruction !== null

    // The errors show only once the reader has tried to create: a form that opens with two
    // red fields is telling them off for not having filled in what they have not reached yet.
    // Once they have tried, the marks stay live — they clear field by field as each is fixed.
    const [attempted, setAttempted] = useState(false)
    // The app's provider refused the event, most often because its connection is not active.
    const [appRefused, setAppRefused] = useState(false)
    const errors = useMemo<{agent?: string; runsWhen?: string; instruction?: string}>(() => {
        if (appRefused) return {runsWhen: t("automations.editor.createFailedReconnect")}
        if (!attempted) return {}
        return {
            agent: missing.agent ? t("automations.editor.errPickAgent") : undefined,
            runsWhen:
                missing.runsWhen === "schedule"
                    ? t("automations.editor.errChooseWhen")
                    : missing.runsWhen === "event"
                      ? t("automations.editor.errChooseEvent")
                      : missing.runsWhen === "filters"
                        ? t("automations.editor.errFilters")
                        : undefined,
            instruction:
                missing.instruction === "failed"
                    ? t("automations.editor.errAgentLoadFailed")
                    : undefined,
        }
    }, [appRefused, attempted, missing, t])

    const {create: createEntity} = useAutomation(undefined, draft.kind)

    const setName = useCallback((name: string) => {
        setDraft((current) => ({...current, name}))
    }, [])
    const setCron = useCallback((cron: string) => {
        setDraft((current) => ({...current, cron}))
    }, [])
    const setInputs = useCallback((inputsFields: Record<string, unknown>) => {
        setDraft((current) => ({...current, inputsFields}))
    }, [])
    const setAgent = useCallback((agentId: string) => {
        setDraft((current) => ({...current, agentId}))
    }, [])
    const setIncludeEvent = useCallback((includeEvent: boolean) => {
        setDraft((current) => ({...current, includeEvent}))
    }, [])
    // A draft's kind is still free: nothing has been created, so switching is a local change of
    // which half of the "Runs when" control is showing.
    const setKind = useCallback((kind: AutomationKind) => {
        setDraft((current) => ({...current, kind}))
    }, [])
    const setEvent = useCallback(({connectionId, eventKey, triggerConfig}: EventSelection) => {
        setAppRefused(false)
        setDraft((current) => ({...current, connectionId, eventKey, triggerConfig}))
    }, [])

    /** A blocked press turns the field errors on: it points at what is missing. */
    const create = useCallback(async (): Promise<AutomationCreateResult> => {
        if (saving.current) return {kind: "refused"}
        if (blocked) {
            setAttempted(true)
            return {kind: "refused"}
        }
        saving.current = true
        try {
            // The name is optional: an unnamed automation is saved under the name the heading has
            // been previewing, not under a blank.
            const created = await createEntity(
                buildAutomationCreate(
                    {
                        ...draft,
                        name: defaultAutomationName({
                            typed: draft.name,
                            preview,
                            agentName,
                            eventName,
                        }),
                    },
                    references,
                ),
            )
            return created?.id ? {kind: "created", id: created.id} : {kind: "failed"}
        } catch (error) {
            if (errorStatus(error) !== 424) return {kind: "failed"}
            setAppRefused(true)
            return {kind: "refused"}
        } finally {
            saving.current = false
        }
    }, [agentName, blocked, createEntity, draft, eventName, preview, references])

    return {
        draft,
        dirty,
        preview,
        agentName,
        /** The name it is saved under when none is typed. */
        generatedName:
            eventName ||
            generatedAutomationLabel(
                preview,
                agentName,
                t("automations.editor.untitledAutomation"),
            ),
        blocked,
        /** The agent still loads: where the instruction goes is not known yet. */
        agentLoading: missing.instruction === "loading",
        errors,
        setName,
        setAgent,
        setCron,
        setKind,
        setEvent,
        setInputs,
        setIncludeEvent,
        create,
    }
}

export type AutomationCreateState = ReturnType<typeof useAutomationCreate>
